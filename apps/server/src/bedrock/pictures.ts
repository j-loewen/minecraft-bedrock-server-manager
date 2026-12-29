import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Readable } from 'node:stream';
import { z } from 'zod';
import { PICTURE_MAX_BYTES, PICTURE_MAX_SIDE, PICTURES_MAX_COUNT, PICTURES_MAX_PIXELS, type PicturesDto } from '@bedrock/shared';
import type { AppConfig } from '../config';
import { badRequest, conflict, notFound } from '../lib/errors';
import { readText, writeFileAtomic } from '../lib/files';
import { imageInfo } from '../lib/image-size';
import { hashFolder, packJson, syncPacks } from './generated-packs';
import type { BedrockService } from './service';
import type { WorldService } from './worlds';

/** In a world's folder: the images and their list. The packs are made from it. */
export const PICTURES_DIR = 'pictures';
/** Folder of the generated packs, in the world's behavior_packs and resource_packs. */
export const PICTURES_PACK = 'bsm_pictures';
const STATE_FILE = `${PICTURES_DIR}/pictures.json`;
/** Raise it when `sync` writes something else: worlds get new packs at their next start. */
const GENERATOR = 3;

const uuid = z.string().regex(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
/** Worlds are uploaded too, so this is checked like any other input. */
const stateSchema = z
  .object({
    on: z.boolean(),
    /** Ids of the packs, different for each world: devices keep packs by id and version. */
    packs: z.object({ behavior: uuid, resource: uuid }),
    /** Never used before, also not by a deleted picture: frames in the world still refer to that. */
    nextId: z.number().int().min(1).max(100_000),
    pictures: z
      .array(
        z.object({
          id: z.number().int().min(1),
          name: z.string().max(64),
          type: z.enum(['png', 'jpeg']),
          width: z.number().int().min(1).max(PICTURE_MAX_SIDE),
          height: z.number().int().min(1).max(PICTURE_MAX_SIDE),
        }),
      )
      .max(PICTURES_MAX_COUNT),
  })
  .refine((s) => new Set(s.pictures.map((p) => p.id)).size === s.pictures.length && s.pictures.every((p) => p.id < s.nextId));
type State = z.infer<typeof stateSchema>;
type Picture = State['pictures'][number];

const here = path.dirname(fileURLToPath(import.meta.url));

/** The parts of the packs that are always the same: next to the bundle, or at the package root in dev. */
function templateDir(): string {
  const candidates = [path.join(here, 'features/pictures/pack'), path.resolve(here, '../../features/pictures/pack')];
  const found = candidates.find((dir) => fs.existsSync(path.join(dir, 'behavior')));
  if (!found) throw new Error(`Template of the picture packs not found (looked in ${candidates.join(', ')})`);
  return found;
}

/** null: the world never had pictures. */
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
export function picturePacks(worldDir: string): string[] {
  try {
    return Object.values(readState(worldDir)?.packs ?? {});
  } catch {
    return [];
  }
}

const fileOf = (worldDir: string, { id, type }: Picture) => path.join(worldDir, PICTURES_DIR, `${id}.${type === 'png' ? 'png' : 'jpg'}`);
const remove = (target: string) => fs.rmSync(target, { recursive: true, force: true, maxRetries: 5 });

/** Images of a world that players hang on walls. The app makes a behavior and a resource pack of them. */
export class PictureService {
  private template = templateDir();
  private templateHash: string;

  constructor(
    private config: AppConfig,
    private bedrock: BedrockService,
    private worlds: WorldService,
  ) {
    this.templateHash = hashFolder(this.template, GENERATOR);
    bedrock.beforeStart.push({ what: 'picture frames', run: (world) => this.sync(world) });
  }

  private dirOf(world: string): string {
    this.bedrock.assertInstalled();
    if (!this.worlds.names().includes(world)) throw notFound('This world does not exist', 'world_not_found');
    return this.worlds.dirOf(world);
  }

  read(world: string): PicturesDto {
    const state = readState(this.dirOf(world));
    return { on: state?.on ?? false, pictures: (state?.pictures ?? []).map(({ type: _, ...picture }) => picture) };
  }

  image(world: string, id: number): { file: string; type: Picture['type'] } {
    const dir = this.dirOf(world);
    const picture = readState(dir)?.pictures.find((p) => p.id === id);
    const file = picture && fileOf(dir, picture);
    if (!file || !fs.existsSync(file)) throw notFound('This picture does not exist', 'picture_not_found');
    return { file, type: picture.type };
  }

  // ---- Changes

  /** Returns whether it was different before. */
  setOn = (world: string, on: boolean): Promise<boolean> =>
    this.worlds.exclusive(async () => {
      const state = this.stateOf(world);
      if (state.on === on) return false;
      // Minecraft may drop things from a world that it does not know any more.
      if (!on) await this.worlds.makeBackup(world, 'before-change');
      this.save(world, { ...state, on }, true);
      return true;
    });

  add(world: string, name: string, body: Readable): Promise<void> {
    this.dirOf(world);
    return this.worlds.withWorkDir(async (work) => {
      const data = fs.readFileSync(await this.worlds.receive(body, work, PICTURE_MAX_BYTES));
      const info = imageInfo(data);
      if (!info || Math.max(info.width, info.height) > PICTURE_MAX_SIDE) throw badRequest(`Send a PNG or JPEG image with up to ${PICTURE_MAX_SIDE} pixels per side`, 'picture_invalid');
      await this.worlds.exclusive(async () => {
        const state = this.stateOf(world);
        const pixels = [...state.pictures, info].reduce((sum, p) => sum + p.width * p.height, 0);
        if (pixels > PICTURES_MAX_PIXELS || state.pictures.length >= PICTURES_MAX_COUNT) throw conflict('This world has too many pictures', 'pictures_full');
        const picture: Picture = { id: state.nextId, name, ...info };
        writeFileAtomic(fileOf(this.dirOf(world), picture), data);
        this.save(world, { ...state, nextId: state.nextId + 1, pictures: [...state.pictures, picture] });
      });
    });
  }

  rename = (world: string, id: number, name: string): Promise<void> =>
    this.worlds.exclusive(async () => {
      const state = this.stateOf(world);
      this.pictureIn(state, id);
      this.save(world, { ...state, pictures: state.pictures.map((p) => (p.id === id ? { ...p, name } : p)) });
    });

  /** Returns its name. */
  remove = (world: string, id: number): Promise<string> =>
    this.worlds.exclusive(async () => {
      const state = this.stateOf(world);
      const picture = this.pictureIn(state, id);
      this.save(world, { ...state, pictures: state.pictures.filter((p) => p !== picture) });
      remove(fileOf(this.dirOf(world), picture));
      return picture.name;
    });

  private stateOf = (world: string): State =>
    readState(this.dirOf(world)) ?? { on: false, packs: { behavior: randomUUID(), resource: randomUUID() }, nextId: 1, pictures: [] };

  private pictureIn(state: State, id: number): Picture {
    const picture = state.pictures.find((p) => p.id === id);
    if (!picture) throw notFound('This picture does not exist', 'picture_not_found');
    return picture;
  }

  private save(world: string, state: State, switched = false) {
    writeFileAtomic(path.join(this.dirOf(world), STATE_FILE), packJson(state));
    // Players of the running server still fetch its packs: they are replaced at the next start.
    if (this.bedrock.openWorld() !== world) this.sync(world);
    else if (state.on || switched) this.bedrock.needsRestart();
  }

  // ---- The packs

  /** Brings a world's packs in line with its pictures. No server may use the world. */
  sync(world: string) {
    const dir = this.worlds.dirOf(world);
    const state = readState(dir);
    if (!state) return;
    syncPacks(dir, this.config.dataDir, {
      folder: PICTURES_PACK,
      name: 'Picture frames',
      scriptApi: '2.0.0',
      on: state.on,
      ids: state.packs,
      template: this.template,
      wanted: createHash('sha256').update(this.templateHash).update(JSON.stringify(state)).digest('hex'),
      write: (behavior, resource) => {
        this.writeBehavior(behavior, state);
        this.writeResource(resource, dir, state);
      },
    });
  }

  private writeBehavior(dir: string, { packs, pictures }: State) {
    const list = pictures.map((p) => ({ id: p.id, name: p.name, width: p.width, height: p.height, icon: `textures/bsm_pictures/${path.basename(fileOf('', p))}` }));
    fs.writeFileSync(path.join(dir, 'scripts', 'pictures.js'), `export const pack = '${packs.resource}';\nexport const pictures = ${JSON.stringify(list, null, 2)};\n`);
  }

  private writeResource(dir: string, worldDir: string, { nextId, pictures }: State) {
    const textures: Record<string, string> = { missing: 'textures/bsm_pictures/missing' };
    for (const picture of pictures) {
      const source = fileOf(worldDir, picture);
      if (!fs.existsSync(source)) continue;
      fs.copyFileSync(source, path.join(dir, 'textures', 'bsm_pictures', path.basename(source)));
      textures[`p${picture.id}`] = `textures/bsm_pictures/${picture.id}`;
    }
    // The position is the picture's id. 0: none chosen yet; deleted ones stay as gaps.
    const list = Array.from({ length: nextId }, (_, id) => (textures[`p${id}`] ? `Texture.p${id}` : 'Texture.missing'));
    const write = (file: string, content: unknown) => writeFileAtomic(path.join(dir, file), packJson(content));
    write('entity/picture.entity.json', {
      format_version: '1.10.0',
      'minecraft:client_entity': {
        description: {
          identifier: 'bsm_pictures:picture',
          // Soft edges too, unlike entity_alphatest.
          materials: { default: 'entity_alphablend' },
          textures,
          geometry: { default: 'geometry.bsm_pictures' },
          animations: { hang: 'animation.bsm_pictures.hang' },
          scripts: { animate: ['hang'] },
          render_controllers: ['controller.render.bsm_pictures'],
        },
      },
    });
    write('render_controllers/picture.render_controllers.json', {
      format_version: '1.8.0',
      render_controllers: {
        'controller.render.bsm_pictures': {
          arrays: { textures: { 'Array.pictures': list } },
          geometry: 'Geometry.default',
          materials: [{ '*': 'Material.default' }],
          textures: ["Array.pictures[q.property('bsm_pictures:picture')]"],
        },
      },
    });
  }
}
