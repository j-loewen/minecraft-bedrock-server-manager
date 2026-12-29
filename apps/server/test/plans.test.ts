import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import zlib from 'node:zlib';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { AddonsDto, PlanContentsDto, PlansDto } from '@bedrock/shared';
import { fromJava, shapeOf } from '../src/bedrock/plans/blocks';
import { readStructure, type Structure } from '../src/bedrock/plans/structure';
import type { AppConfig } from '../src/config';
import { decodePng, decodeTga, encodePng } from '../src/lib/pixels';
import { client, makeApp, SETUP, waitForState } from './helpers';
import { litematic, mcstructure, nbt } from './structures';
import { fakeForms, type Answer } from './forms';

/** The block at a position, as "name" with its states; undefined: the plan says nothing. */
function blockIn({ size, palette, cells }: Structure, x: number, y: number, z: number) {
  const cell = cells[x + z * size[0] + y * size[0] * size[2]]!;
  if (cell < 2) return ['', 'air'][cell] || undefined;
  return palette[cell - 2];
}

describe('structures', () => {
  it('of Bedrock are read in both versions', () => {
    const data = mcstructure([2, 3, 4], [['air', {}], ['oak_stairs', { weirdo_direction: 2, upside_down_bit: true }], ['structure_void', {}]], (x, y, z) => (x === 1 && y === 2 && z === 3 ? 1 : y === 0 ? 0 : x === 0 && y === 1 ? 2 : -1));
    const read = readStructure(data);
    expect(read).toMatchObject({ format: 'mcstructure', size: [2, 3, 4] });
    expect(blockIn(read, 1, 2, 3)).toEqual({ name: 'oak_stairs', states: { weirdo_direction: 2, upside_down_bit: true } });
    expect(blockIn(read, 1, 0, 3)).toBe('air');
    expect(blockIn(read, 0, 1, 0)).toBeUndefined();
    expect(blockIn(read, 1, 1, 0)).toBeUndefined();

    // Version 2: one list with both layers.
    const two = nbt({
      format_version: 2,
      size: Int32Array.from([1, 1, 2]),
      structure: { block_indices: Int32Array.from([-1, 0, -1, -1]), palette: { default: { block_palette: { list: [{ name: 'minecraft:stone', states: {} }] } } } },
    }, true);
    expect(blockIn(readStructure(two), 0, 0, 1)).toEqual({ name: 'stone', states: {} });
  });

  it('of Java are translated, with several parts and negative sizes', () => {
    const stairs = { facing: 'west', half: 'top', shape: 'straight', waterlogged: 'false' };
    // 5 entries need 3 bits, so some numbers lie across two 64-bit values.
    const palette: [string, Record<string, string>][] = [['air', {}], ['oak_stairs', stairs], ['grass', {}], ['not_a_block', {}], ['oak_log', { axis: 'x' }]];
    const read = readStructure(litematic([
      { position: [0, 0, 0], size: [5, 5, 5], palette, at: (x, y, z) => (x + y * 5 + z * 25) % 5 },
      { position: [-1, 6, 2], size: [-2, -2, 1], palette: [['air', {}], ['stone', {}]], at: (x, y) => (x === 0 && y === 0 ? 1 : 0) },
    ]));
    expect(read).toMatchObject({ format: 'litematic', size: [7, 7, 5] });
    for (let i = 0; i < 125; i++) {
      const [x, y, z] = [i % 5, Math.floor(i / 5) % 5, Math.floor(i / 25)];
      const want = ['air', 'oak_stairs', 'short_grass', 'java:not_a_block', 'oak_log'][i % 5];
      const block = blockIn(read, x + 2, y, z);
      expect(typeof block === 'object' ? block.name : block).toBe(want);
    }
    expect(blockIn(read, 3, 0, 0)).toMatchObject({ states: { weirdo_direction: 1, upside_down_bit: true } });
    expect(blockIn(read, 6, 0, 0)).toMatchObject({ states: { pillar_axis: 'x' } });
    expect([...read.untranslated]).toEqual([['minecraft:not_a_block', 25]]);
    // The lowest corner of the second part.
    expect(blockIn(read, 0, 5, 2)).toMatchObject({ name: 'stone' });
    expect(blockIn(read, 0, 0, 0)).toBeUndefined();
  });

  it('are refused when damaged or too large, without using much memory', () => {
    const code = (data: Buffer) => {
      try {
        readStructure(data);
        return 'read';
      } catch (err) {
        return (err as { code?: string }).code;
      }
    };
    const good = mcstructure([2, 2, 2], [['stone', {}]], () => 0);
    expect(code(good)).toBe('read');
    for (let i = 0; i < good.length; i += 7) expect(code(good.subarray(0, i))).toBe('plan_invalid');
    expect(code(Buffer.from('something else'))).toBe('plan_invalid');
    expect(code(zlib.gzipSync(Buffer.from('something else')))).toBe('plan_invalid');
    expect(code(nbt({ size: Int32Array.from([257, 1, 1]) }, true))).toBe('plan_too_large');
    expect(code(nbt({ size: Int32Array.from([256, 384, 256]) }, true))).toBe('plan_too_large');
    expect(code(nbt({ size: Int32Array.from([1, -1, 1]) }, true))).toBe('plan_invalid');
    // Unpacks to 200 MB.
    expect(code(zlib.gzipSync(Buffer.alloc(200 * 1024 * 1024)))).toBe('plan_invalid');
  });

  it('know blocks and their shapes', () => {
    const java = (name: string, properties = {}) => fromJava(`minecraft:${name}`, properties);
    expect(java('oak_door', { facing: 'east', half: 'upper', hinge: 'right', open: 'false', powered: 'false' })).toEqual({
      name: 'wooden_door', states: { door_hinge_bit: true, 'minecraft:cardinal_direction': 'south', open_bit: false, upper_block_bit: true },
    });
    expect(java('repeater', { delay: '3', facing: 'west' })).toMatchObject({ name: 'unpowered_repeater', states: { repeater_delay: 2, 'minecraft:cardinal_direction': 'west' } });
    // Left out: as the block normally is.
    expect(java('oak_log')).toMatchObject({ states: { pillar_axis: 'y' } });
    expect(java('white_wool')).toEqual({ name: 'white_wool', states: {} });
    expect(java('chest', { facing: 'south', type: 'left' })).toMatchObject({ states: { 'minecraft:cardinal_direction': 'south' } });
    expect(java('cauldron', { level: '2' })).toMatchObject({ states: { cauldron_liquid: 'water' } });
    expect(java('constructor')).toBeNull();
    expect(shapeOf({ name: 'oak_slab', states: { 'minecraft:vertical_half': 'top' } })).toEqual([[0, 0.5, 0, 1, 1, 1]]);
    // States this version doesn't have.
    expect(shapeOf({ name: 'oak_slab', states: { 'minecraft:vertical_half': 'top', later: 1 } })).toEqual([[0, 0.5, 0, 1, 1, 1]]);
    expect(shapeOf({ name: 'addon:thing', states: {} })).toBeUndefined();
  });
});

describe('images of textures', () => {
  const rgba = Buffer.from([255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 0, 9, 8, 7, 6]);

  it('are read as PNG and TGA', () => {
    expect(decodePng(encodePng({ width: 2, height: 2, rgba }))).toEqual({ width: 2, height: 2, rgba });
    const tga = (type: number, body: number[]) => {
      const head = Buffer.alloc(18);
      head.set([2, 0, 2, 0, 32, 0x20], 12);
      head[2] = type;
      return Buffer.concat([head, Buffer.from(body)]);
    };
    const bgra = [0, 0, 255, 255, 0, 255, 0, 128, 255, 0, 0, 0, 7, 8, 9, 6];
    expect(decodeTga(tga(2, bgra)).rgba).toEqual(rgba);
    expect(decodeTga(tga(10, [1, ...bgra.slice(0, 8), 0x81, 1, 2, 3, 4])).rgba.subarray(4)).toEqual(Buffer.from([0, 255, 0, 128, 3, 2, 1, 4, 3, 2, 1, 4]));
    expect(() => decodeTga(tga(2, bgra.slice(1)))).toThrow();
    expect(() => decodePng(Buffer.from('no'))).toThrow();
  });
});

const WORLD = 'Bedrock level';
let textures: string;
beforeAll(() => {
  textures = fs.mkdtempSync(path.join(os.tmpdir(), 'bedrock-textures-'));
  const put = (file: string, data: string | Buffer) => {
    fs.mkdirSync(path.dirname(path.join(textures, file)), { recursive: true });
    fs.writeFileSync(path.join(textures, file), data);
  };
  put('blocks.json', '// As Mojang writes it\n{"format_version":[1,1,0],"stone":{"textures":"stone"},"oak_log":{"textures":{"up":"log_top","down":"log_top","side":"log_side"}},"dirt":{"textures":"../../../secret"}}');
  put('textures/terrain_texture.json', '{"texture_data":{"stone":{"textures":["textures/blocks/stone"]},"log_top":{"textures":"textures/blocks/log_top"},"log_side":{"textures":"textures/blocks/log_side"},"../../../secret":{"textures":"textures/../../secret"}}}');
  const tile = (r: number, g: number, b: number) => encodePng({ width: 16, height: 16, rgba: Buffer.from(Array.from({ length: 1024 }, (_, i) => [r, g, b, 255][i % 4]!)) });
  put('textures/blocks/stone.png', tile(120, 120, 120));
  put('textures/blocks/log_top.png', tile(200, 150, 90));
});

describe('building plans', () => {
  let app: FastifyInstance;
  let config: AppConfig;
  let admin: ReturnType<typeof client>;
  const url = `/api/worlds/${encodeURIComponent(WORLD)}/plans`;

  beforeEach(async () => {
    ({ app, config } = await makeApp({ TEXTURES_URL: textures }));
    admin = client(app);
    await admin.register('alice');
    await admin.post('/api/server/setup', SETUP);
    await waitForState(app, 'running');
  });
  afterEach(async () => {
    await app.close();
  });

  const file = (rel: string, world = WORLD) => path.join(config.serverDir, 'worlds', world, rel);
  const json = (rel: string, world = WORLD) => JSON.parse(fs.readFileSync(file(rel, world), 'utf8'));
  const add = (name: string, data: Buffer) => admin.upload(`${url}/upload?${new URLSearchParams({ name })}`, data);
  const stop = async () => {
    await admin.post('/api/server/stop');
    await waitForState(app, 'stopped');
  };
  /** 20 x 3 x 2: a floor of stone, a log on it, and a door. */
  const build = mcstructure(
    [20, 3, 2],
    [['air', {}], ['stone', {}], ['oak_log', { pillar_axis: 'y' }], ['wooden_door', { upper_block_bit: false }], ['wooden_door', { upper_block_bit: true }], ['oak_double_slab', {}]],
    (x, y, z) => (y === 0 ? 1 : x === 0 && y === 1 && z === 0 ? 2 : x === 2 && z === 0 ? 2 + y : x === 4 && y === 1 && z === 0 ? 5 : 0),
  );

  it('come with the next start, with a model for each part', async () => {
    expect((await admin.get(url)).json()).toEqual({ on: false, plans: [] });
    expect((await add('House', build)).statusCode).toBe(201);
    const { plans } = (await admin.put(url, { on: true })).json<PlansDto>();
    expect(plans).toMatchObject([{ id: 1, name: 'House', format: 'mcstructure', size: [20, 3, 2], blocks: 44 }]);
    expect(app.bedrock.status()).toMatchObject({ state: 'running', restartNeeded: true });
    expect(fs.existsSync(file('behavior_packs/bsm_plans'))).toBe(false);
    expect((await admin.get(`${url}/1/contents`)).json<PlanContentsDto>()).toEqual({
      materials: [{ name: 'Stone', count: 40 }, { name: 'Oak slab', count: 2 }, { name: 'Oak log', count: 1 }, { name: 'Wooden door', count: 1 }],
      untranslated: [],
    });

    await stop();
    await admin.post('/api/server/start');
    await waitForState(app, 'running');
    const behavior = json('behavior_packs/bsm_plans/manifest.json');
    expect(json('world_behavior_packs.json')).toEqual([{ pack_id: behavior.header.uuid, version: behavior.header.version }]);
    const { plans: inGame } = (await import(pathToFileURL(file('behavior_packs/bsm_plans/scripts/plans.js')).href)) as { plans: { id: number; texture: number; sections: { x: number; model: number; sides: number }[] }[] };
    expect(inGame).toMatchObject([{ id: 1, texture: 1, sections: [{ x: 0, model: 1 }, { x: 16, model: 2 }] }]);

    const models = json('resource_packs/bsm_plans/models/entity/plan_1_0.geo.json')['minecraft:geometry'] as { description: { identifier: string }; bones: { name: string; cubes?: { origin: number[]; size: number[]; uv: Record<string, unknown> }[] }[] }[];
    const client = json('resource_packs/bsm_plans/entity/section.entity.json')['minecraft:client_entity'].description;
    const { arrays } = json('resource_packs/bsm_plans/render_controllers/section.render_controllers.json').render_controllers['controller.render.bsm_plans.section'];
    expect(arrays.geometries['Array.models'].map((name: string) => client.geometry[name.replace('Geometry.', '')])).toEqual(['geometry.bsm_plans.none', ...models.map((m) => m.description.identifier)]);
    expect(arrays.textures['Array.textures'].map((name: string) => client.textures[name.replace('Texture.', '')])).toEqual(['textures/bsm_plans/extra', 'textures/bsm_plans/1']);

    // The second part: 4 x 2 blocks of stone, without the sides between them and to the first part.
    const bones = models[1]!.bones;
    expect(bones.map((b) => b.name)).toEqual(['root', 'l0']);
    expect(bones[1]!.cubes!.flatMap((c) => Object.keys(c.uv)).sort()).toEqual([...Array(8).fill('down'), ...Array(4).fill('north'), ...Array(4).fill('south'), ...Array(8).fill('up'), 'west', 'west']);
    expect(inGame[0]!.sections[1]!.sides).toBe(26);
    // In the first part, one stone is under the log: its upper side only shows while the log is hidden.
    expect(models[0]!.bones.map((b) => b.name)).toEqual(expect.arrayContaining(['l0', 't0', 'l1', 'l2']));
    // The game shows transparency only if it is in the texture.
    const texture = decodePng(fs.readFileSync(file('resource_packs/bsm_plans/textures/bsm_plans/1.png')));
    expect(Math.max(...texture.rgba.filter((_, i) => i % 4 === 3))).toBe(179);
  });

  it('keep their packs until something changes, and never use an id again', async () => {
    await stop();
    await admin.put(url, { on: true });
    const version = () => json('behavior_packs/bsm_plans/manifest.json').header.version as number[];
    const versions = [version()];
    await add('A', build);
    versions.push(version());
    expect((await admin.patch(`${url}/1`, { name: 'B' })).json<PlansDto>().plans[0]!.name).toBe('B');
    versions.push(version());
    await admin.delete(`${url}/1`);
    await add('C', litematic([{ position: [0, 0, 0], size: [1, 1, 1], palette: [['nope', {}]], at: () => 0 }]));
    versions.push(version());
    expect(new Set(versions.map(String)).size).toBe(4);
    expect((await admin.get(url)).json<PlansDto>().plans).toMatchObject([{ id: 2, name: 'C' }]);
    expect((await admin.get(`${url}/2/contents`)).json()).toEqual({ materials: [], untranslated: [{ name: 'minecraft:nope', count: 1 }] });
    expect(fs.readdirSync(file('plans')).sort()).toEqual(['2', 'plans.json']);
    expect((await admin.get(`${url}/1/contents`)).json().error).toBe('plan_not_found');
    expect((await admin.delete(`${url}/1`)).json().error).toBe('plan_not_found');
    // Starting again changes nothing, or every player would download them again.
    await admin.post('/api/server/start');
    await waitForState(app, 'running');
    expect(version()).toEqual(versions[3]);
  });

  it('live next to picture frames', async () => {
    await stop();
    await admin.put(url, { on: true });
    await admin.put(`/api/worlds/${encodeURIComponent(WORLD)}/pictures`, { on: true });
    const before = json('world_behavior_packs.json');
    expect(before).toHaveLength(2);
    await admin.post('/api/server/start');
    await waitForState(app, 'running');
    await stop();
    expect(json('world_behavior_packs.json')).toEqual(before);
    const addons = (await admin.get('/api/addons')).json<AddonsDto>();
    expect(addons.packs).toEqual([]);
    expect(addons.worlds[0]).toMatchObject({ behavior: [], resource: [] });
    await admin.put(url, { on: false });
    expect(json('world_behavior_packs.json')).toHaveLength(1);
  });

  it('are refused when they are no plan, empty, or too much', async () => {
    const send = async (data: Buffer) => (await add('x', data)).json().error;
    expect(await send(Buffer.from('nothing'))).toBe('plan_invalid');
    expect(await send(mcstructure([1, 1, 1], [['air', {}]], () => 0))).toBe('plan_empty');
    expect((await add('a\nb', build)).json().error).toBe('single_line');
    await add('x', build);
    const state = json('plans/plans.json');
    fs.writeFileSync(file('plans/plans.json'), JSON.stringify({ ...state, plans: [{ ...state.plans[0], sides: 399_990 }] }));
    expect(await send(build)).toBe('plans_full');
    expect(fs.readdirSync(file('plans')).sort()).toEqual(['1', 'plans.json']);
  });

  it('say so when the textures can not be fetched', async () => {
    await app.close();
    ({ app, config } = await makeApp({ TEXTURES_URL: 'http://127.0.0.1:9/none' }));
    admin = client(app);
    await admin.register('alice');
    await admin.post('/api/server/setup', SETUP);
    await waitForState(app, 'running');
    expect((await add('x', build)).json().error).toBe('textures_failed');
  });

  it('do not keep the server from starting when their list is damaged, and are in copies', async () => {
    await add('House', build);
    await admin.post(`/api/worlds/${encodeURIComponent(WORLD)}/duplicate`, { name: 'Copy' });
    expect(fs.readdirSync(file('plans/1', 'Copy')).sort()).toEqual(['blocks.json', 'model.json', 'texture.png', 'upload.mcstructure']);
    await stop();
    fs.writeFileSync(file('plans/plans.json'), '{"on":true,"plans":[{"id":"../../x"}]}');
    expect((await admin.get(url)).json().error).toBe('file_damaged');
    await admin.post('/api/server/start');
    await waitForState(app, 'running');
    expect(app.bedrock.logLines().some((l) => l.level === 'error' && l.text.includes('plans.json'))).toBe(true);
  });
});

/** The script inside Minecraft, with stand-ins for the game. */
describe('the script of the building plans', () => {
  type Place = { x: number; y: number; z: number };
  const handlers: Record<string, (event: unknown) => void> = {};
  const on = (name: string) => ({ subscribe: (handler: (event: unknown) => void) => (handlers[name] = handler) });
  const intervals: (() => void)[] = [];
  const jobs: Iterator<unknown>[] = [];
  const answers: Answer[] = [];
  const forms: string[] = [];
  const saved: Record<string, string> = {};
  const blocks = new Map<string, [string, Record<string, unknown>]>();
  const bars: string[] = [];
  let ids = 0;
  let entities: Entity[] = [];
  class Entity {
    isValid = true;
    id = String(ids++);
    props: Record<string, unknown> = {};
    constructor(public typeId: string, public location: Place) {}
    setProperty = (key: string, value: unknown) => (this.props[key.replace('bsm_plans:', '')] = value);
    teleport = (at: Place) => (this.location = at);
    remove = () => {
      this.isValid = false;
      entities = entities.filter((e) => e !== this);
    };
  }
  const blockAt = (at: Place) => {
    const [typeId, states] = blocks.get(`${at.x},${at.y},${at.z}`) ?? ['minecraft:air', {}];
    return { ...at, typeId, dimension, permutation: { getAllStates: () => states } };
  };
  const dimension = {
    id: 'minecraft:overworld',
    getBlock: blockAt,
    spawnEntity: (typeId: string, at: Place) => {
      const entity = new Entity(typeId, at);
      entities.push(entity);
      return entity;
    },
  };
  class Player {
    isValid = true;
    dimension = dimension;
    location = { x: 10.5, y: 64, z: 10.5 };
    sees = new Set<Entity>();
    items = [{ typeId: 'bsm_plans:plan', amount: 1 }, { typeId: 'minecraft:stone', amount: 5 }];
    selectedSlotIndex = 0;
    isSneaking = false;
    /** The block they look at from above. */
    looksAt: Place | undefined;
    getBlockFromViewDirection = () => this.looksAt && { block: this.looksAt, face: 'Up' };
    getEntitiesFromViewDirection = () => signs().map((entity) => ({ entity }));
    constructor(public id: string, public name = id) {}
    getRotation = () => ({ x: 0, y: 0 });
    getComponent = () => ({ container: { size: this.items.length, getItem: (i: number) => this.items[i] } });
    setPropertyOverrideForEntity = (entity: Entity) => this.sees.add(entity);
    sendMessage = () => undefined;
    onScreenDisplay = { setActionBar: (text: string) => bars.push(text) };
  }
  const players = [new Player('a'), new Player('b')] as [Player, Player];
  /** Lets the game run: what is due, and jobs up to an end of the endless one. */
  const run = async () => {
    intervals.forEach((work) => work());
    for (const job of jobs.splice(0)) while (!job.next().done);
    await new Promise((r) => setTimeout(r, 10));
    for (const job of jobs.splice(0)) while (!job.next().done);
    await new Promise((r) => setTimeout(r, 10));
  };
  const sections = () => entities.filter((e) => e.typeId === 'bsm_plans:section');
  const signs = () => entities.filter((e) => e.typeId === 'bsm_plans:sign');
  const marks = () => entities.filter((e) => e.typeId === 'bsm_plans:mark');
  const put = (x: number, y: number, z: number, name: string, states = {}) => blocks.set(`${x},${y},${z}`, [`minecraft:${name}`, states]);

  it('shows, turns and checks previews', async () => {
    let use: (event: unknown) => void = () => undefined;
    // Two blocks along x: stone, then stairs that go up to the east; above the stone, air.
    const plan = {
      id: 3, name: 'Step', size: [2, 2, 1], blocks: 2, texture: 1,
      palette: [{ name: 'stone', states: {} }, { name: 'oak_stairs', states: { weirdo_direction: 0, upside_down_bit: false } }],
      sections: [{ x: 0, y: 0, z: 0, model: 1, sides: 12, data: `2,3,0*${(254).toString(36)},1*2,0*${(4096 - 258).toString(36)}` }],
    };
    vi.doMock('@minecraft/server', () => ({
      BlockPermutation: { resolve: (id: string) => ({ getItemStack: () => ({ typeId: id }) }) },
      EntityComponentTypes: { Inventory: 'minecraft:inventory' },
      Player,
      system: {
        beforeEvents: { startup: on('startup') },
        runTimeout: (work: () => void, ticks: number) => (ticks < 20 ? work() : setTimeout(work, 1)),
        runInterval: (work: () => void) => intervals.push(work),
        runJob: (job: Iterator<unknown>) => jobs.push(job),
      },
      world: {
        afterEvents: { playerPlaceBlock: on('place'), playerInteractWithEntity: on('tap'), playerLeave: on('leave'), worldLoad: on('load') },
        getAllPlayers: () => players,
        getDimension: () => dimension,
        getDynamicProperty: (key: string) => saved[key],
        setDynamicProperty: (key: string, value: string) => (saved[key] = value),
      },
    }));
    vi.doMock('@minecraft/server-ui', () => fakeForms(answers, forms));
    const script = path.resolve(import.meta.dirname, '../plans/pack/behavior/scripts/main.js');
    vi.doMock(path.join(path.dirname(script), 'plans.js'), () => ({ plans: [plan] }));
    // One of a plan that was deleted.
    saved['bsm_plans:previews'] = JSON.stringify([{ n: 1, plan: 1 }]);
    await import(pathToFileURL(script).href);
    handlers.startup!({ itemComponentRegistry: { registerCustomComponent: (_: string, c: { onUseOn: typeof use }) => (use = c.onUseOn) } });
    handlers.load!({});
    expect(saved['bsm_plans:previews']).toBe('[]');
    const [alice, bob] = players;
    const previews = () => JSON.parse(saved['bsm_plans:previews']!);
    const useIt = async (source: Player) => {
      use({ source });
      await run();
    };
    const tap = async (player: Player, ...how: Answer[]) => {
      answers.push(...how);
      handlers.tap!({ player, target: signs()[0] });
      await run();
      await run();
      expect(answers).toEqual([]);
    };

    // Stage 1 and 2: the preview goes where Alice looks, and is not saved yet.
    alice.looksAt = { x: 20, y: 63, z: 30 };
    answers.push((form) => form.press('Step (2 x 2 x 1)'));
    await useIt(alice);
    expect(previews()).toEqual([]);
    expect(signs()).toEqual([]);
    expect(sections()).toHaveLength(1);
    const [ghost] = sections();
    expect(ghost).toMatchObject({ location: { x: 28, y: 64, z: 38 }, props: { model: 1, texture: 1, yaw: 0, from: 0, to: 16 } });
    alice.looksAt = { x: 10, y: 63, z: 10 };
    await run();
    // Moved, not made again. Only Alice sees it.
    expect(sections()).toEqual([ghost]);
    expect(ghost).toMatchObject({ location: { x: 18, y: 64, z: 18 } });
    expect(ghost!.props.shown).toBeUndefined();
    expect(alice.sees.has(ghost!)).toBe(true);
    expect(bob.sees.size).toBe(0);
    // Each time she sneaks, it turns once. The near edge stays where she looks.
    alice.isSneaking = true;
    await run();
    expect(ghost!.props.yaw).toBe(90);
    expect(ghost!.location).toEqual({ x: 3, y: 64, z: 18 });
    for (let i = 0; i < 3; i++) {
      alice.isSneaking = false;
      await run();
      alice.isSneaking = true;
      await run();
    }
    alice.isSneaking = false;
    expect(ghost!.props.yaw).toBe(0);
    // With something else in the hand, it stays.
    alice.selectedSlotIndex = 1;
    alice.looksAt = { x: 50, y: 63, z: 50 };
    await run();
    expect(ghost!.location).toEqual({ x: 18, y: 64, z: 18 });
    expect(bars.at(-1)).toContain('Take the Building Plan');
    alice.selectedSlotIndex = 0;
    alice.looksAt = { x: 10, y: 63, z: 10 };

    // Small steps, all the way around and back, then placed. The menu stops it from following.
    answers.push((form) => {
      form.set('Blocks per step', 5);
      form.press('Forward');
      expect(ghost!.location).toEqual({ x: 18, y: 64, z: 23 });
      form.press('Left');
      expect(ghost!.location).toEqual({ x: 23, y: 64, z: 23 });
      form.press('Right');
      form.press('Back');
      for (let i = 0; i < 4; i++) form.press('Turn');
      expect(ghost!.location).toEqual({ x: 18, y: 64, z: 18 });
      form.press('Place it here');
    });
    await useIt(alice);
    expect(previews()).toMatchObject([{ plan: 3, x: 10, y: 64, z: 10, yaw: 0, shared: false, by: 'a', sign: { x: 10, z: 9, yaw: 0 } }]);
    expect(signs()).toHaveLength(1);
    expect(alice.sees.has(signs()[0]!)).toBe(true);
    expect(bob.sees.size).toBe(0);
    // The sign of a private preview does nothing for Bob, and it is not in his menu.
    const before = forms.length;
    await tap(bob);
    expect(forms).toHaveLength(before);
    await useIt(bob);
    expect(forms.at(-1)).toContain('What do you want to build?');
    expect(forms.at(-1)).not.toContain('Placed');

    // Right, turned the wrong way, and wrong.
    put(10, 64, 10, 'stone');
    put(11, 64, 10, 'oak_stairs', { weirdo_direction: 1, upside_down_bit: false, 'minecraft:corner': 'inner_left' });
    await run();
    expect(marks()).toMatchObject([{ location: { x: 11.5, y: 64, z: 10.5 }, props: { kind: 1 } }]);
    expect(signs()[0]!.props.progress).toBe(50);
    await run();
    expect(bars.at(-1)).toMatch(/^Step .*50%$/);
    put(11, 64, 10, 'dirt');
    handlers.place!({ player: alice, block: blockAt({ x: 11, y: 64, z: 10 }) });
    expect(marks()).toMatchObject([{ props: { kind: 0 } }]);
    expect(bars.at(-1)).toContain('Oak stairs');
    put(11, 64, 10, 'oak_stairs', { weirdo_direction: 0, upside_down_bit: false });
    // Too much is only marked when asked for.
    put(10, 65, 10, 'dirt');
    await run();
    expect(marks()).toEqual([]);
    expect(signs()[0]!.props.progress).toBe(100);
    await tap(alice, (form) => form.set('Mark near me', 2));
    expect(marks()).toMatchObject([{ location: { x: 10.5, y: 65, z: 10.5 }, props: { kind: 2 } }]);
    blocks.delete('10,65,10');

    // The materials: everything is built. Back leads to the menu of the sign.
    await tap(alice, (form) => form.press('Materials'), (form) => form.press('Back'), () => undefined);
    expect(forms.some((f) => f.includes('100% built (2 of 2 blocks)') && f.includes('Stone: all 1 are built'))).toBe(true);
    expect(forms.at(-1)).toContain('100% built (2 of 2 blocks)');

    // Another place: until it is placed, the old one is what is saved. Turned, stairs have to look elsewhere.
    await tap(alice, (form) => form.press('Find another place'));
    expect(signs()).toEqual([]);
    alice.isSneaking = true;
    await run();
    alice.isSneaking = false;
    expect(previews()[0]).toMatchObject({ x: 10, z: 10, yaw: 0 });
    answers.push((form) => form.press('Cancel'));
    await useIt(alice);
    expect(sections()[0]!.props.yaw).toBe(0);
    expect(signs()).toHaveLength(1);
    await tap(alice, (form) => form.press('Find another place'));
    alice.isSneaking = true;
    await run();
    alice.isSneaking = false;
    answers.push((form) => form.press('Place it here'));
    await useIt(alice);
    expect(previews()[0]).toMatchObject({ x: 10, y: 64, z: 10, yaw: 90 });
    put(10, 64, 11, 'oak_stairs', { weirdo_direction: 0, upside_down_bit: false });
    await run();
    expect(marks()).toMatchObject([{ location: { x: 10.5, y: 64, z: 11.5 }, props: { kind: 1 } }]);
    put(10, 64, 11, 'oak_stairs', { weirdo_direction: 2, upside_down_bit: false });
    await run();
    expect(marks()).toEqual([]);

    // For everyone, and only the second layer.
    await tap(alice, (form) => {
      form.set('Everyone sees it', true);
      form.set('Layers', 1);
      form.press('Layer up');
      form.press('Layer up');
    });
    expect(previews()[0]).toMatchObject({ shared: true, mode: 1, layer: 1 });
    expect(sections()[0]).toMatchObject({ props: { shown: true, from: 1, to: 1 } });
    // Hidden: only the sign stays.
    await tap(alice, (form) => form.set('Show the preview', false));
    expect(sections()).toEqual([]);
    expect(signs()).toHaveLength(1);
    await tap(alice, (form) => form.set('Show the preview', true));
    expect(sections()).toHaveLength(1);

    // Nobody near: nothing is there. Then it comes back.
    for (const player of players) player.location.x = 500;
    await run();
    expect(entities).toEqual([]);
    for (const player of players) player.location.x = 10;
    await run();
    expect(sections()).toHaveLength(1);

    // Who leaves while moving it leaves it where it was. A new one is gone then.
    await tap(bob, (form) => form.press('Find another place'));
    bob.looksAt = { x: 40, y: 63, z: 40 };
    await run();
    handlers.leave!({ playerId: 'b' });
    expect(sections()[0]).toMatchObject({ location: { x: 3, y: 64, z: 18 } });
    answers.push((form) => form.press('Step'));
    await useIt(bob);
    expect(sections()).toHaveLength(2);
    handlers.leave!({ playerId: 'b' });
    expect(sections()).toHaveLength(1);
    expect(previews()).toHaveLength(1);

    // Bob may not make it private, but remove it.
    await tap(bob, (form) => {
      expect(() => form.set('Everyone sees it', false)).toThrow();
      form.press('Remove');
    });
    expect(entities).toEqual([]);
    expect(previews()).toEqual([]);
  });
});
