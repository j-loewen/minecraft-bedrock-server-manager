import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { z } from 'zod';
import { PLAN_MAX_BYTES, PLANS_MAX_COUNT, PLANS_MAX_SIDES, type PlanContentsDto, type PlansDto } from '@bedrock/shared';
import type { AppConfig } from '../config';
import { badRequest, conflict, notFound } from '../lib/errors';
import { readText, writeFileAtomic } from '../lib/files';
import { hashFolder, packJson, syncPacks } from './generated-packs';
import { plansDir, type Block } from './plans/blocks';
import { anchorModels, buildModel, countBlocks, type Model, type Section } from './plans/model';
import { readStructure, type Structure } from './plans/structure';
import { BlockTextures, tilesOf } from './plans/textures';
import type { BedrockService } from './service';
import type { WorldService } from './worlds';

/** In a world's folder: the plans and their list. The packs are made from it. */
export const PLANS_DIR = 'plans';
/** Folder of the generated packs, in the world's behavior_packs and resource_packs. */
export const PLANS_PACK = 'bsm_plans';
const STATE_FILE = `${PLANS_DIR}/plans.json`;
/** Raise it when `write` makes something else: worlds get new packs at their next start. */
const GENERATOR = 2;
/** Raise it when `buildModel` makes something else: plans are then made again from their upload. */
const MODELS = 2;

const uuid = z.string().regex(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
const count = z.number().int().min(0);
/** Worlds are uploaded too, so this is checked like any other input. */
const stateSchema = z
  .object({
    on: z.boolean(),
    /** Ids of the packs, different for each world: devices keep packs by id and version. */
    packs: z.object({ behavior: uuid, resource: uuid }),
    /** Never used before, also not by a deleted plan: previews in the world still refer to that. */
    nextId: z.number().int().min(1).max(100_000),
    plans: z
      .array(
        z.object({
          id: z.number().int().min(1),
          name: z.string().max(64),
          format: z.enum(['mcstructure', 'litematic', 'schem', 'schematic']),
          size: z.tuple([count, count, count]),
          blocks: count,
          sides: count,
          /** The `MODELS` that made it. */
          made: count.default(1),
        }),
      )
      .max(PLANS_MAX_COUNT),
  })
  .refine((s) => new Set(s.plans.map((p) => p.id)).size === s.plans.length && s.plans.every((p) => p.id < s.nextId));
type State = z.infer<typeof stateSchema>;
type Plan = State['plans'][number];

/** Files of a plan, in plans/<id>. The upload is kept too, to make the others again if a later version of the app needs that. */
const MODEL = 'model.json';
const TEXTURE = 'texture.png';
const BLOCKS = 'blocks.json';
/** What the script in the game needs. */
interface BlocksFile {
  palette: Block[];
  sections: Section[];
  untranslated: { name: string; count: number }[];
  counts: number[];
}

/** null: the world never had plans. */
function readState(worldDir: string): State | null {
  const text = readText(path.join(worldDir, STATE_FILE));
  if (text === null) return null;
  try {
    return stateSchema.parse(JSON.parse(text));
  } catch {
    throw conflict(`${STATE_FILE} is damaged; please correct it by hand`, 'file_damaged', { params: { file: STATE_FILE } });
  }
}

/** Ids of the packs this app makes for a world. Users don't switch them like others. */
export function planPacks(worldDir: string): string[] {
  try {
    return Object.values(readState(worldDir)?.packs ?? {});
  } catch {
    return [];
  }
}

const folderOf = (worldDir: string, id: number) => path.join(worldDir, PLANS_DIR, String(id));
const remove = (target: string) => fs.rmSync(target, { recursive: true, force: true, maxRetries: 5 });

/** Two slabs in one block: oak_double_slab, double_cut_copper_slab. */
const DOUBLE_SLAB = /double_(?=.*slab$)/;

/** The item that a block is made of: "Oak door" for both halves. null: part of something that is already counted. */
function itemOf({ name, states }: Block): { name: string; times: number } | null {
  if (states.upper_block_bit === true || states.head_piece_bit === true) return null;
  const item = name
    .replace(/^java:/, '')
    .replace(DOUBLE_SLAB, '')
    .replace(/^(unlit|unpowered|powered|flowing)_/, '')
    .replace(/^lit_(?!pumpkin)/, '')
    .replace(/^.*:/, '')
    .replaceAll('_', ' ');
  return { name: item.charAt(0).toUpperCase() + item.slice(1), times: DOUBLE_SLAB.test(name) ? 2 : 1 };
}

/** Builds that players see as a preview in the world. The app makes a behavior and a resource pack of them. */
export class PlanService {
  private template = path.join(plansDir(), 'pack');
  private templateHash = hashFolder(this.template, GENERATOR);
  private textures: BlockTextures;

  constructor(
    private config: AppConfig,
    private bedrock: BedrockService,
    private worlds: WorldService,
  ) {
    this.textures = new BlockTextures(config);
    bedrock.beforeStart.push({ what: 'building plans', run: (world) => this.sync(world) });
  }

  private dirOf(world: string): string {
    this.bedrock.assertInstalled();
    if (!this.worlds.names().includes(world)) throw notFound('This world does not exist', 'world_not_found');
    return this.worlds.dirOf(world);
  }

  read(world: string): PlansDto {
    const state = readState(this.dirOf(world));
    return { on: state?.on ?? false, plans: (state?.plans ?? []).map(({ made: _, ...plan }) => plan) };
  }

  contents(world: string, id: number): PlanContentsDto {
    const dir = this.dirOf(world);
    this.planIn(this.stateOf(world), id);
    const text = readText(path.join(folderOf(dir, id), BLOCKS));
    if (text === null) throw notFound('This plan does not exist', 'plan_not_found');
    const { palette, counts, untranslated } = JSON.parse(text) as BlocksFile;
    const materials = new Map<string, number>();
    palette.forEach((block, i) => {
      // Those have no item in Bedrock and are listed on their own.
      const item = block.name.startsWith('java:') ? null : itemOf(block);
      if (item) materials.set(item.name, (materials.get(item.name) ?? 0) + counts[i]! * item.times);
    });
    return { materials: [...materials].map(([name, n]) => ({ name, count: n })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)), untranslated };
  }

  // ---- Changes

  /** Returns whether it was different before. */
  setOn = (world: string, on: boolean): Promise<boolean> =>
    this.worlds.exclusive(async () => {
      const state = this.stateOf(world);
      if (state.on === on) return false;
      this.save(world, { ...state, on }, true);
      return true;
    });

  add(world: string, name: string, body: Readable): Promise<void> {
    this.dirOf(world);
    return this.worlds.withWorkDir(async (work) => {
      const upload = await this.worlds.receive(body, work, PLAN_MAX_BYTES);
      const structure = readStructure(await fs.promises.readFile(upload));
      const counts = countBlocks(structure);
      const blocks = counts.reduce((sum, n) => sum + n, 0);
      if (!blocks) throw badRequest('There are no blocks in this plan', 'plan_empty');
      const { sides, tiles } = await this.texturesOf(structure);
      await this.worlds.exclusive(async () => {
        const state = this.stateOf(world);
        const free = PLANS_MAX_SIDES - state.plans.reduce((sum, p) => sum + p.sides, 0);
        const model = state.plans.length < PLANS_MAX_COUNT ? await buildModel(state.nextId, structure, sides, tiles, free) : null;
        if (!model) throw conflict('This world has no space for this plan', 'plans_full');
        const { format, size } = structure;
        const made = path.join(work, 'plan');
        await fs.promises.mkdir(made);
        await this.writeFiles(made, structure, model);
        await fs.promises.rename(upload, path.join(made, `upload.${format}`));
        const target = folderOf(this.dirOf(world), state.nextId);
        remove(target);
        await fs.promises.mkdir(path.dirname(target), { recursive: true });
        await fs.promises.rename(made, target);
        const plan: Plan = { id: state.nextId, name, format, size, blocks, sides: model.sides, made: MODELS };
        this.save(world, { ...state, nextId: state.nextId + 1, plans: [...state.plans, plan] });
      });
    });
  }

  private async texturesOf({ palette }: Structure) {
    const sides = await this.textures.sides(palette);
    return { sides, tiles: await this.textures.tiles(sides.flatMap(tilesOf)) };
  }

  private async writeFiles(dir: string, structure: Structure, model: Model) {
    const file: BlocksFile = {
      palette: structure.palette,
      sections: model.sections,
      untranslated: [...structure.untranslated].map(([name, n]) => ({ name, count: n })),
      counts: countBlocks(structure),
    };
    await fs.promises.writeFile(path.join(dir, MODEL), JSON.stringify(model.geometries));
    await fs.promises.writeFile(path.join(dir, TEXTURE), model.texture);
    await fs.promises.writeFile(path.join(dir, BLOCKS), JSON.stringify(file));
  }

  /** Makes the models of plans again that an earlier version of the app made. What fails stays as it was, until the next time. */
  async refresh(failed: (err: unknown) => void) {
    if (!this.bedrock.status().version) return;
    for (const world of this.worlds.names()) {
      try {
        const old = this.stateOf(world).plans.filter((p) => p.made < MODELS);
        for (const plan of old) await this.remake(world, plan).catch(failed);
      } catch (err) {
        failed(err);
      }
    }
  }

  private remake = (world: string, { id, format }: Plan): Promise<void> =>
    this.worlds.withWorkDir(async (work) => {
      const structure = readStructure(await fs.promises.readFile(path.join(folderOf(this.dirOf(world), id), `upload.${format}`)));
      const { sides, tiles } = await this.texturesOf(structure);
      // It was let in before, so it stays even if it became larger than a new one may be.
      const model = await buildModel(id, structure, sides, tiles, Infinity);
      if (!model) return;
      await this.writeFiles(work, structure, model);
      await this.worlds.exclusive(async () => {
        const state = this.stateOf(world);
        // It may be gone by now.
        if (!state.plans.some((p) => p.id === id)) return;
        for (const file of [MODEL, TEXTURE, BLOCKS]) await fs.promises.rename(path.join(work, file), path.join(folderOf(this.dirOf(world), id), file));
        this.save(world, { ...state, plans: state.plans.map((p) => (p.id === id ? { ...p, sides: model.sides, made: MODELS } : p)) });
      });
    });

  rename = (world: string, id: number, name: string): Promise<void> =>
    this.worlds.exclusive(async () => {
      const state = this.stateOf(world);
      this.planIn(state, id);
      this.save(world, { ...state, plans: state.plans.map((p) => (p.id === id ? { ...p, name } : p)) });
    });

  /** Returns its name. */
  remove = (world: string, id: number): Promise<string> =>
    this.worlds.exclusive(async () => {
      const state = this.stateOf(world);
      const plan = this.planIn(state, id);
      this.save(world, { ...state, plans: state.plans.filter((p) => p !== plan) });
      remove(folderOf(this.dirOf(world), id));
      return plan.name;
    });

  private stateOf = (world: string): State =>
    readState(this.dirOf(world)) ?? { on: false, packs: { behavior: randomUUID(), resource: randomUUID() }, nextId: 1, plans: [] };

  private planIn(state: State, id: number): Plan {
    const plan = state.plans.find((p) => p.id === id);
    if (!plan) throw notFound('This plan does not exist', 'plan_not_found');
    return plan;
  }

  private save(world: string, state: State, switched = false) {
    writeFileAtomic(path.join(this.dirOf(world), STATE_FILE), packJson(state));
    // Players of the running server still fetch its packs: they are replaced at the next start.
    if (this.bedrock.openWorld() !== world) this.sync(world);
    else if (state.on || switched) this.bedrock.needsRestart();
  }

  // ---- The packs

  /** Brings a world's packs in line with its plans. No server may use the world. */
  sync(world: string) {
    const dir = this.worlds.dirOf(world);
    const state = readState(dir);
    if (!state) return;
    syncPacks(dir, this.config.dataDir, {
      folder: PLANS_PACK,
      name: 'Building plans',
      // With the event for the attack key (2.5.0) and for damage.
      scriptApi: '2.9.0',
      on: state.on,
      ids: state.packs,
      template: this.template,
      wanted: createHash('sha256').update(this.templateHash).update(JSON.stringify(state)).digest('hex'),
      write: (behavior, resource) => this.write(dir, state, behavior, resource),
    });
  }

  private write(worldDir: string, { plans }: State, behavior: string, resource: string) {
    // Models are numbered through all plans: the entity picks one by its number. 0 is empty.
    // Without a default that is large enough, the game may only show a model while its entity is in view.
    const geometry: Record<string, string> = { default: 'geometry.bsm_plans.none', none: 'geometry.bsm_plans.none' };
    const largest = { visible_bounds_width: 0, visible_bounds_height: 0, visible_bounds_offset: [0, 0, 0] };
    const textures: Record<string, string> = { none: 'textures/bsm_plans/wrong' };
    const models = ['Geometry.none'];
    const pictures = ['Texture.none'];
    fs.mkdirSync(path.join(resource, 'models/entity'), { recursive: true });
    fs.mkdirSync(path.join(behavior, 'scripts/plans'), { recursive: true });
    const lines: string[] = [];
    for (const { id, name, size, blocks } of plans) {
      const folder = folderOf(worldDir, id);
      const file = readText(path.join(folder, BLOCKS));
      const model = readText(path.join(folder, MODEL));
      if (file === null || model === null) continue;
      const { palette, sections } = JSON.parse(file) as BlocksFile;
      const first = models.length;
      const geometries = JSON.parse(model) as Parameters<typeof anchorModels>[1];
      const { anchors, bounds } = anchorModels(sections, geometries);
      largest.visible_bounds_width = Math.max(largest.visible_bounds_width, bounds.visible_bounds_width);
      largest.visible_bounds_height = Math.max(largest.visible_bounds_height, bounds.visible_bounds_height);
      geometries.forEach((one, i) => {
        geometry[`p${id}_${i}`] = one.description.identifier;
        models.push(`Geometry.p${id}_${i}`);
      });
      // Several files: a device reads small ones more easily.
      for (let i = 0; i < geometries.length; i += 16) {
        fs.writeFileSync(path.join(resource, 'models/entity', `plan_${id}_${i / 16}.geo.json`), JSON.stringify({ format_version: '1.12.0', 'minecraft:geometry': geometries.slice(i, i + 16) }));
      }
      fs.copyFileSync(path.join(folder, TEXTURE), path.join(resource, 'textures/bsm_plans', `${id}.png`));
      textures[`p${id}`] = `textures/bsm_plans/${id}`;
      const forScript = { id, name, size, blocks, texture: pictures.push(`Texture.p${id}`) - 1, palette, sections: sections.map((s, i) => ({ ...s, at: anchors[i], model: s.model < 0 ? 0 : first + s.model })) };
      fs.writeFileSync(path.join(behavior, 'scripts/plans', `${id}.js`), `export default ${JSON.stringify(forScript)};\n`);
      lines.push(`import p${id} from './plans/${id}.js';`);
    }
    const ids = lines.map((line) => line.split(' ')[1]);
    fs.writeFileSync(path.join(behavior, 'scripts/plans.js'), `${[...lines, `export const plans = [${ids.join(', ')}];`].join('\n')}\n`);

    const property = (name: string) => `q.property('bsm_plans:${name}')`;
    const layers = Array.from({ length: 16 }, (_, n) => [
      { [`l${n}`]: `${property('from')} <= ${n} && ${property('to')} >= ${n}` },
      // The upper sides that the next layer covers.
      { [`t${n}`]: `${property('to')} == ${n}` },
    ]).flat();
    const put = (file: string, content: unknown) => writeFileAtomic(path.join(resource, file), JSON.stringify(content));
    put('models/entity/none.geo.json', {
      format_version: '1.12.0',
      'minecraft:geometry': [{ description: { identifier: 'geometry.bsm_plans.none', texture_width: 16, texture_height: 16, ...largest }, bones: [{ name: 'root', pivot: [0, 0, 0] }] }],
    });
    put('entity/section.entity.json', {
      format_version: '1.10.0',
      'minecraft:client_entity': {
        description: {
          identifier: 'bsm_plans:section',
          materials: { default: 'entity_alphablend' },
          textures,
          geometry,
          animations: { turn: 'animation.bsm_plans.turn' },
          scripts: { animate: ['turn'] },
          render_controllers: [{ 'controller.render.bsm_plans.section': property('shown') }],
        },
      },
    });
    put('render_controllers/section.render_controllers.json', {
      format_version: '1.8.0',
      render_controllers: {
        'controller.render.bsm_plans.section': {
          arrays: { geometries: { 'Array.models': models }, textures: { 'Array.textures': pictures } },
          geometry: `Array.models[${property('model')}]`,
          materials: [{ '*': 'Material.default' }],
          textures: [`Array.textures[${property('texture')}]`],
          part_visibility: [{ '*': true }, ...layers],
          // Or it would be dark inside of blocks.
          ignore_lighting: true,
        },
      },
    });
  }
}
