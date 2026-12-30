import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import zlib from 'node:zlib';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { AddonsDto, PlanContentsDto, PlansDto } from '@bedrock/shared';
import { fromJava, legacyBlocks, plansDir, shapeOf } from '../src/bedrock/plans/blocks';
import { anchorModels, buildModel } from '../src/bedrock/plans/model';
import { connect, needsConnections, partsOf } from '../src/bedrock/plans/parts';
import { readStructure, type Structure } from '../src/bedrock/plans/structure';
import type { AppConfig } from '../src/config';
import { decodePng, decodeTga, encodePng } from '../src/lib/pixels';
import { client, makeApp, SETUP, waitForState } from './helpers';
import { litematic, mcstructure, nbt, varints } from './structures';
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

  it('of WorldEdit are read in all versions', () => {
    // More than 127 kinds need two bytes.
    const names = ['air', 'stone', 'oak_stairs[facing=west,half=top]', 'nope:thing', ...Array.from({ length: 200 }, (_, i) => `oak_log[axis=${'xyz'[i % 3]}]${' '.repeat(i)}`)];
    const Palette = Object.fromEntries(names.map((name, i) => [name.startsWith('nope') ? name : `minecraft:${name}`, i]));
    const cells = [0, 1, 2, 3, 0, 1];
    const [size, blocks] = [{ Width: 3, Height: 2, Length: 1 }, varints(cells)];
    const files: Parameters<typeof nbt>[0][] = [
      { Version: 2, ...size, Palette, BlockData: blocks },
      { Schematic: { Version: 3, ...size, Blocks: { Palette, Data: blocks } } },
    ];
    for (const file of files) {
      const read = readStructure(zlib.gzipSync(nbt(file, false)));
      expect(read).toMatchObject({ format: 'schem', size: [3, 2, 1] });
      expect(blockIn(read, 0, 0, 0)).toBe('air');
      expect(blockIn(read, 1, 0, 0)).toEqual({ name: 'stone', states: {} });
      expect(blockIn(read, 2, 0, 0)).toMatchObject({ name: 'oak_stairs', states: { weirdo_direction: 1, upside_down_bit: true } });
      expect(blockIn(read, 0, 1, 0)).toMatchObject({ name: 'java:nope:thing' });
      expect([...read.untranslated]).toEqual([['nope:thing', 1]]);
    }
    const long = nbt({ Width: 2, Height: 1, Length: 1, Palette: { 'minecraft:stone': 300, 'minecraft:dirt': 5 }, BlockData: varints([300, 5]) }, false);
    expect(blockIn(readStructure(zlib.gzipSync(long)), 1, 0, 0)).toMatchObject({ name: 'dirt' });
    for (const bad of [varints([300]), varints([300, 6]), Buffer.from([255, 255, 255, 255, 255, 255])]) {
      const file = nbt({ Width: 2, Height: 1, Length: 1, Palette: { 'minecraft:stone': 300 }, BlockData: bad }, false);
      expect(() => readStructure(zlib.gzipSync(file))).toThrow('not a structure');
    }
  });

  it('from before Java 1.13 are translated from numbers', () => {
    // All that Minecraft had are still known.
    expect(legacyBlocks()).toHaveLength(4096);
    expect(legacyBlocks().filter(({ name, properties }) => !fromJava(name, properties))).toEqual([]);
    // Side by side: a door, a lilac, oak stairs above granite, and a block of a mod.
    const lower = [[64, 1], [175, 1], [1, 1], [44, 1]];
    const upper = [[64, 9], [175, 8], [53, 6], [300 - 256, 2]];
    const all = [...lower, ...upper] as [number, number][];
    const read = readStructure(zlib.gzipSync(nbt({
      Materials: 'Alpha', Width: 4, Height: 2, Length: 1,
      Blocks: Buffer.from(all.map(([id]) => id)), Data: Buffer.from(all.map(([, data]) => data)), AddBlocks: Buffer.from([0, 0, 0, 0x10]),
    }, false)));
    expect(read).toMatchObject({ format: 'schematic', size: [4, 2, 1] });
    const door = (half: string) => fromJava('oak_door', { facing: 'south', half, hinge: 'right', open: 'false' })!;
    expect(blockIn(read, 0, 0, 0)).toEqual(door('lower'));
    expect(blockIn(read, 0, 1, 0)).toEqual(door('upper'));
    expect(blockIn(read, 1, 0, 0)).toEqual(fromJava('lilac', { half: 'lower' }));
    expect(blockIn(read, 1, 1, 0)).toEqual(fromJava('lilac', { half: 'upper' }));
    expect(blockIn(read, 2, 0, 0)).toMatchObject({ name: 'granite' });
    expect(blockIn(read, 2, 1, 0)).toEqual(fromJava('oak_stairs', { facing: 'south', half: 'top' }));
    expect(blockIn(read, 3, 0, 0)).toEqual(fromJava('sandstone_slab', { type: 'bottom' }));
    expect([...read.untranslated]).toEqual([['block_300:2', 1]]);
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

describe('the look of blocks', () => {
  const boxes = (name: string, states = {}) => partsOf({ name, states })!.map((p) => p.box);
  const sides = (...on: string[]) => Object.fromEntries(['east', 'north', 'south', 'west'].map((s) => [`minecraft:connection_${s}`, on.includes(s)]));

  it('is not the shape that players can touch', () => {
    expect(boxes('oak_fence', sides())).toEqual([[6, 0, 6, 10, 16, 10]]);
    expect(boxes('oak_fence', sides('east'))).toEqual([[6, 0, 6, 10, 16, 10], [10, 6, 7, 16, 9, 9], [10, 12, 7, 16, 15, 9]]);
    // A body, a lid, and two crossed pictures of the chain.
    const lantern = partsOf({ name: 'lantern', states: { hanging: true } })!;
    expect(lantern.map((p) => p.box)).toEqual([[5, 1, 5, 11, 8, 11], [6, 8, 6, 10, 10, 10], [6.5, 11, 8, 9.5, 15, 8], [6.5, 10, 8, 9.5, 16, 8]]);
    expect(lantern[0]!.areas!.north).toEqual([0, 2, 6, 9]);
    expect(partsOf({ name: 'iron_chain', states: { pillar_axis: 'x' } })!.map((p) => p.turn!.by)).toEqual([[0, 45, -90], [0, -45, -90]]);
    expect(partsOf({ name: 'stone', states: {} })).toBeUndefined();
    expect(partsOf({ name: 'sea_lantern', states: {} })).toBeUndefined();
    expect(partsOf({ name: 'addon:thing', states: {} })).toBeUndefined();
  });

  it('is known for all states of all blocks, and only uses their own textures', () => {
    const { bedrock } = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(plansDir(), 'blocks.json.gz'))).toString()) as { bedrock: [string, Record<string, string>][] };
    const wrong = new Set<string>();
    for (const [name, states] of bedrock) {
      for (const { box, areas, turn } of partsOf({ name, states }) ?? []) {
        const numbers = [...box, ...(turn ? [...turn.by, ...turn.around] : [])];
        const inside = Object.values(areas ?? {}).every((area) => area.length === 4 && area.every((n) => n >= 0 && n <= 16));
        if (!inside || !numbers.every(Number.isFinite) || [0, 1, 2].some((i) => box[i]! > box[i + 3]!)) wrong.add(name);
      }
    }
    expect([...wrong]).toEqual([]);
  });

  it('depends on the neighbours if the file does not say what is connected', () => {
    const fence = { name: 'oak_fence', states: {} };
    expect(needsConnections(fence)).toBe(true);
    expect(needsConnections({ name: 'oak_fence', states: sides() })).toBe(false);
    const around: Record<string, [string, Record<string, string>]> = {
      north: ['spruce_fence', {}], east: ['fence_gate', { 'minecraft:cardinal_direction': 'south' }], south: ['fence_gate', { 'minecraft:cardinal_direction': 'south' }], west: ['nether_brick_fence', {}],
    };
    expect(connect(fence, (side) => ({ name: around[side]![0], states: around[side]![1], solid: false })).states).toEqual(sides('north', 'east'));
    expect(connect(fence, (side) => (side === 'west' ? { name: 'stone', states: {}, solid: true } : undefined)).states).toEqual(sides('west'));
  });

  it('has turned parts, which stay at their place when the model moves', async () => {
    const structure = readStructure(mcstructure([1, 1, 1], [['iron_chain', { pillar_axis: 'y' }]], () => 0));
    const { geometries, sections } = (await buildModel(1, structure, [{ up: '', down: '', north: '', south: '', east: '', west: '' }], new Map(), 1e6))!;
    const cubes = (geometries as { bones: { cubes?: { origin: number[]; pivot: number[]; rotation: number[] }[] }[] }[])[0]!.bones.flatMap((b) => b.cubes ?? []);
    expect(cubes.map((c) => c.rotation)).toEqual([[0, -45, 0], [0, 45, 0]]);
    const distance = () => cubes.map((c) => c.pivot.map((n, i) => Math.round((n - c.origin[i]!) * 100) / 100));
    const before = distance();
    anchorModels(sections, geometries as never);
    expect(distance()).toEqual(before);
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
    expect(arrays.textures['Array.textures'].map((name: string) => client.textures[name.replace('Texture.', '')])).toEqual(['textures/bsm_plans/wrong', 'textures/bsm_plans/1']);

    // The second part: 4 x 2 blocks of stone, without the sides between them and to the first part.
    const bones = models[1]!.bones;
    expect(bones.map((b) => b.name)).toEqual(['root', 'l0']);
    expect(bones[1]!.cubes!.flatMap((c) => Object.keys(c.uv)).sort()).toEqual([...Array(8).fill('down'), ...Array(4).fill('north'), ...Array(4).fill('south'), ...Array(8).fill('up'), 'west', 'west']);
    expect(inGame[0]!.sections[1]!.sides).toBe(26);
    // In the first part, one stone is under the log: its upper side only shows while the log is hidden.
    expect(models[0]!.bones.map((b) => b.name)).toEqual(expect.arrayContaining(['l0', 't0', 'l1', 'l2']));
    // The entity of a part stands where there is no block, or nobody could place that one. The game knows how large it is.
    const cubes = (models[1]!.bones as { cubes?: { origin: number[] }[] }[]).flatMap((b) => b.cubes ?? []);
    const second = (inGame[0]!.sections as unknown as { at: number[] }[])[1]!;
    expect(second.at).toEqual([8, 8, 8]);
    expect(Math.min(...cubes.map((c) => c.origin[0]!))).toBeCloseTo(-8.5 * 16, 0);
    expect(Math.min(...cubes.map((c) => c.origin[1]!))).toBeCloseTo(-8.5 * 16, 0);
    expect(Math.max(...cubes.map((c) => c.origin[2]!))).toBeLessThan(8.5 * 16);
    const none = json('resource_packs/bsm_plans/models/entity/none.geo.json')['minecraft:geometry'][0].description;
    expect(client.geometry.default).toBe('geometry.bsm_plans.none');
    expect(none.visible_bounds_width).toBeGreaterThanOrEqual(24);
    expect(none.visible_bounds_height).toBeGreaterThanOrEqual(17);
    // The game shows transparency only if it is in the texture.
    const texture = decodePng(fs.readFileSync(file('resource_packs/bsm_plans/textures/bsm_plans/1.png')));
    expect(Math.max(...texture.rgba.filter((_, i) => i % 4 === 3))).toBe(179);
  });

  it('have no entity in a place for a block, also when they are solid', async () => {
    const structure = readStructure(mcstructure([16, 40, 16], [['stone', {}], ['air', {}]], (x, y, z) => (y < 20 || (y < 32 && x + z > 0) ? 0 : 1)));
    const { geometries, sections } = (await buildModel(1, structure, [{ up: '', down: '', north: '', south: '', east: '', west: '' }], new Map(), 1e6))!;
    const { anchors, bounds } = anchorModels(sections, geometries as never);
    // Straight above the first; the only free column of the second; the third is not solid.
    expect(anchors[0]).toEqual([8, 32, 8]);
    expect(anchors[1]).toEqual([0, 8, 0]);
    expect(bounds.visible_bounds_height).toBe(66);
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

  it('of an earlier version get new models', async () => {
    await stop();
    await admin.put(url, { on: true });
    await add('House', build);
    const model = fs.readFileSync(file('plans/1/model.json'), 'utf8');
    const state = json('plans/plans.json');
    const { made, ...old } = state.plans[0];
    fs.writeFileSync(file('plans/plans.json'), JSON.stringify({ ...state, plans: [old] }));
    fs.writeFileSync(file('plans/1/model.json'), '[]');
    const failures: unknown[] = [];
    await app.plans.refresh((err) => failures.push(err));
    expect(fs.readFileSync(file('plans/1/model.json'), 'utf8')).toBe(model);
    expect(json('plans/plans.json')).toEqual(state);
    // Then there is nothing left to do.
    const version = json('behavior_packs/bsm_plans/manifest.json').header.version;
    await app.plans.refresh((err) => failures.push(err));
    expect(json('behavior_packs/bsm_plans/manifest.json').header.version).toEqual(version);
    // Without its upload, a plan stays as it is.
    fs.writeFileSync(file('plans/plans.json'), JSON.stringify({ ...state, plans: [{ ...old, made: made - 1 }] }));
    fs.rmSync(file('plans/1/upload.mcstructure'));
    await app.plans.refresh((err) => failures.push(err));
    expect(failures).toHaveLength(1);
    expect(fs.readFileSync(file('plans/1/model.json'), 'utf8')).toBe(model);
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
  let tick = 1000;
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
  /** Like in the game, containers give and take copies. */
  class Item {
    nameTag: string | undefined;
    lore: string[] = [];
    props: Record<string, unknown> = {};
    constructor(public typeId: string, public amount = 1) {}
    getLore = () => this.lore;
    setLore = (lore: string[]) => (this.lore = lore);
    getDynamicProperty = (key: string) => this.props[key];
    setDynamicProperty = (key: string, value: unknown) => (this.props[key] = value);
    copy = () => Object.assign(new Item(this.typeId, this.amount), { nameTag: this.nameTag, lore: [...this.lore], props: { ...this.props } });
  }
  class Player {
    isValid = true;
    dimension = dimension;
    location = { x: 10.5, y: 64, z: 10.5 };
    sees = new Set<Entity>();
    items = [new Item('bsm_plans:plan'), new Item('minecraft:stone', 5)];
    /** How often an item was changed. */
    writes = 0;
    rotation = { x: 0, y: 0 };
    selectedSlotIndex = 0;
    /** The block they look at from above. */
    looksAt: Place | undefined;
    getBlockFromViewDirection = () => this.looksAt && { block: this.looksAt, face: 'Up' };
    constructor(public id: string, public name = id) {}
    getRotation = () => this.rotation;
    getComponent = () => ({ container: { size: this.items.length, getItem: (i: number) => this.items[i]?.copy(), setItem: (i: number, item: Item) => (this.writes++, (this.items[i] = item.copy())) } });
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
  const marks = () => entities.filter((e) => e.typeId === 'bsm_plans:mark');
  const put = (x: number, y: number, z: number, name: string, states = {}) => blocks.set(`${x},${y},${z}`, [`minecraft:${name}`, states]);

  it('controls each stage with the item in the hand', async () => {
    let use: (event: unknown) => void = () => undefined;
    // Two blocks along x: stone, then stairs that go up to the east; above the stone, air.
    const plan = {
      id: 3, name: 'Step', size: [2, 2, 1], blocks: 2, texture: 1,
      palette: [{ name: 'stone', states: {} }, { name: 'oak_stairs', states: { weirdo_direction: 0, upside_down_bit: false } }],
      sections: [{ x: 0, y: 0, z: 0, at: [0, 1, 0], model: 1, sides: 12, data: `2,3,0*${(254).toString(36)},1*2,0*${(4096 - 258).toString(36)}` }],
    };
    vi.doMock('@minecraft/server', () => ({
      BlockPermutation: { resolve: (id: string) => ({ getItemStack: () => ({ typeId: id }) }) },
      EntityComponentTypes: { Inventory: 'minecraft:inventory' },
      EntityDamageCause: { entityAttack: 'entityAttack' },
      EntitySwingSource: { Attack: 'Attack', Mine: 'Mine' },
      Player,
      system: {
        get currentTick() {
          return tick;
        },
        beforeEvents: { startup: on('startup') },
        runTimeout: (work: () => void, ticks: number) => (ticks < 20 ? work() : setTimeout(work, 1)),
        runInterval: (work: () => void) => intervals.push(work),
        runJob: (job: Iterator<unknown>) => jobs.push(job),
      },
      world: {
        afterEvents: { playerPlaceBlock: on('place'), playerBreakBlock: on('broken'), playerSwingStart: on('swing'), entityHitBlock: on('hitBlock'), playerLeave: on('leave'), worldLoad: on('load') },
        beforeEvents: { playerBreakBlock: on('break'), entityHurt: on('hurt') },
        getAllPlayers: () => players,
        getDimension: () => dimension,
        getDynamicProperty: (key: string) => saved[key],
        setDynamicProperty: (key: string, value: string) => (saved[key] = value),
      },
    }));
    vi.doMock('@minecraft/server-ui', () => fakeForms(answers, forms));
    const script = path.resolve(import.meta.dirname, '../features/structures/pack/behavior/scripts/main.js');
    vi.doMock(path.join(path.dirname(script), 'plans.js'), () => ({ plans: [plan] }));
    // One of a plan that was deleted, and one from before plans had to be locked.
    const old = { n: 4, plan: 3, dim: 'minecraft:overworld', x: 900, y: 64, z: 900, yaw: 0, layer: 1, by: 'c', name: 'c', shared: false };
    saved['bsm_plans:previews'] = JSON.stringify([{ n: 1, plan: 1 }, { ...old, mode: 2, marks: 1, sign: { x: 1, y: 1, z: 1, yaw: 0 } }]);
    await import(pathToFileURL(script).href);
    handlers.startup!({ itemComponentRegistry: { registerCustomComponent: (_: string, c: { onUseOn: typeof use }) => (use = c.onUseOn) } });
    handlers.load!({});
    expect(JSON.parse(saved['bsm_plans:previews']!)).toEqual([{ ...old, mode: 0, locked: true }]);
    // It is gone for the rest of this test.
    saved['bsm_plans:previews'] = '[]';
    handlers.load!({});
    intervals.splice(3);
    jobs.splice(2);
    const [alice, bob] = players;
    const previews = () => JSON.parse(saved['bsm_plans:previews']!) as Record<string, unknown>[];
    const useIt = async (source: Player, ...how: Answer[]) => {
      tick += 20;
      answers.push(...how);
      use({ source });
      // On a block, the item reports it twice.
      use({ source });
      await run();
      await run();
      expect(answers).toEqual([]);
    };
    /** One click: on blocks, it arrives as two events. */
    const attack = async (player: Player, pitch = 0, yaw = 0, wait = 20) => {
      tick += wait;
      player.rotation = { x: pitch, y: yaw };
      handlers.swing!({ player, swingSource: 'Mine' });
      handlers.hitBlock!({ damagingEntity: player });
      tick += 20;
      await run();
    };
    const lore = (player: Player, slot = 0) => player.items[slot]!.lore.map((line) => line.replace('§r§7', ''));

    // Stage 1: a new plan becomes the plan for a structure. Attack does nothing.
    await attack(alice);
    await useIt(alice, () => undefined);
    expect(alice.items[0]).toMatchObject({ nameTag: undefined, lore: [] });
    await useIt(alice, (form) => form.press('Step (2 x 2 x 1)'));
    expect(forms.at(-1)).toBe('New Plan|A new structure|Step (2 x 2 x 1)');
    expect(alice.items[0]!.nameTag).toBe('§r§aStep');
    expect(lore(alice)).toEqual(['Not placed']);
    await attack(alice);
    expect(entities).toEqual([]);

    // Stage 2: it appears where she looks, once, and stays there. Only she sees it.
    alice.looksAt = { x: 10, y: 63, z: 10 };
    await useIt(alice);
    expect(forms).toHaveLength(2);
    alice.looksAt = { x: 20, y: 63, z: 20 };
    await run();
    expect(sections()).toHaveLength(1);
    const [ghost] = sections();
    expect(ghost).toMatchObject({ location: { x: 10.5, y: 65.5, z: 10.5 }, props: { model: 1, texture: 1, yaw: 0, from: 0, to: 16 } });
    expect(ghost!.props.shown).toBeUndefined();
    expect(alice.sees.has(ghost!)).toBe(true);
    expect(bob.sees.size).toBe(0);
    expect(previews()).toMatchObject([{ n: 5, plan: 3, x: 10, y: 64, z: 10, yaw: 0, shared: false, by: 'a', locked: false }]);
    expect(alice.items[0]!.nameTag).toBe('§r§6Step');
    expect(lore(alice)).toEqual(['Position 10, 64, 10', 'Overworld', 'Turned 0°', 'Not locked']);

    // Stage 3: attack moves it by one block, in all six directions.
    for (const [pitch, yaw, x, y, z] of [[0, 0, 10, 64, 11], [0, 90, 9, 64, 11], [0, 180, 9, 64, 10], [0, -90, 10, 64, 10], [-80, 0, 10, 65, 10], [80, 0, 10, 64, 10]] as const) {
      await attack(alice, pitch, yaw);
      expect(previews()[0]).toMatchObject({ x, y, z });
    }
    expect(sections()).toEqual([ghost]);
    expect(ghost!.location).toEqual({ x: 10.5, y: 65.5, z: 10.5 });
    // Held: not more often than every six ticks. While it moves, the item is left alone.
    const writes = alice.writes;
    tick += 20;
    for (let i = 0; i < 12; i += 2) {
      tick += 2;
      handlers.swing!({ player: alice, swingSource: 'Mine' });
    }
    expect(previews()[0]).toMatchObject({ y: 62 });
    intervals.forEach((work) => work());
    expect(alice.writes).toBe(writes);
    await attack(alice, -80);
    await attack(alice, -80);
    expect(lore(alice)[0]).toBe('Position 10, 64, 10');
    // Other swings are none of its business, and it breaks and hurts nothing.
    handlers.swing!({ player: alice, swingSource: 'UseItem' });
    expect(previews()[0]).toMatchObject({ y: 64 });
    const cancelled = (name: string, event: object) => {
      const full = { cancel: false, ...event };
      handlers[name]!(full);
      return full.cancel;
    };
    expect(cancelled('break', { itemStack: alice.items[0] })).toBe(true);
    expect(cancelled('break', { itemStack: alice.items[1] })).toBe(false);
    expect(cancelled('hurt', { damageSource: { cause: 'entityAttack', damagingEntity: alice } })).toBe(true);
    expect(cancelled('hurt', { damageSource: { cause: 'projectile', damagingEntity: alice } })).toBe(false);
    // In another dimension, it only says so.
    alice.dimension = { ...dimension, id: 'minecraft:nether' };
    await attack(alice);
    expect(bars.at(-1)).toContain('another dimension: Overworld');
    expect(previews()[0]).toMatchObject({ x: 10, z: 10 });
    alice.dimension = dimension;

    // Four turns end where they began. Closing the menu changes nothing.
    await useIt(alice, (form) => {
      for (const yaw of [90, 180, 270, 0]) {
        form.press('Turn by 90°');
        expect(sections()[0]!.props.yaw).toBe(yaw);
      }
    });
    expect(previews()[0]).toMatchObject({ x: 10, z: 10, yaw: 0, locked: false });
    // The place is not final: nothing is marked.
    put(10, 64, 10, 'dirt');
    await run();
    expect(marks()).toEqual([]);

    // Remove: the item stays a plan for it. The next one gets another number.
    await useIt(alice, (form) => form.press('Remove'));
    expect(entities).toEqual([]);
    expect(previews()).toEqual([]);
    expect(alice.items[0]!.nameTag).toBe('§r§aStep');
    // Nothing near: one block in front of her.
    alice.looksAt = undefined;
    alice.rotation = { x: 0, y: 0 };
    await useIt(alice);
    expect(previews()).toMatchObject([{ n: 6, x: 10, y: 64, z: 11 }]);
    await attack(alice, 0, 180);

    // Stage 4: locked. Wrong, turned the wrong way, and right. Too many blocks are not marked.
    await useIt(alice, (form) => form.press('Lock in place'));
    expect(previews()[0]).toMatchObject({ locked: true, z: 10 });
    expect(alice.items[0]!.nameTag).toBe('§r§9Step');
    await run();
    expect(marks()).toMatchObject([{ location: { x: 10.5, y: 64, z: 10.5 }, props: { kind: 0 } }]);
    // White: she has enough stone with her. Red: no stairs.
    await useIt(alice, (form) => form.press('Materials'), () => undefined);
    expect(forms.at(-1)).toContain('§f1x Stone§r');
    expect(forms.at(-1)).toContain('§c1x Oak stairs§r');
    put(10, 64, 10, 'stone');
    put(11, 64, 10, 'oak_stairs', { weirdo_direction: 1, upside_down_bit: false, 'minecraft:corner': 'inner_left' });
    await run();
    expect(marks()).toMatchObject([{ location: { x: 11.5, y: 64, z: 10.5 }, props: { kind: 1 } }]);
    await run();
    expect(lore(alice)).toEqual(['Position 10, 64, 10', 'Overworld', 'Turned 0°', 'Locked', 'Whole structure', '50% built']);
    put(11, 64, 10, 'dirt');
    handlers.place!({ player: alice, block: blockAt({ x: 11, y: 64, z: 10 }) });
    expect(marks()).toMatchObject([{ props: { kind: 0 } }]);
    expect(bars.at(-1)).toContain('Oak stairs');
    // Broken: the mark is gone at once, or nothing could be placed there.
    handlers.broken!({ player: alice, block: blockAt({ x: 11, y: 64, z: 10 }) });
    expect(marks()).toEqual([]);
    put(11, 64, 10, 'oak_stairs', { weirdo_direction: 0, upside_down_bit: false });
    put(10, 65, 10, 'dirt');
    await run();
    await run();
    expect(marks()).toEqual([]);
    expect(lore(alice).at(-1)).toBe('100% built');
    // An item that did not change is not written again.
    const before = alice.writes;
    await run();
    expect(alice.writes).toBe(before);

    // Attack goes through the layers: upwards from the lowest, downwards from the top, then the whole again.
    for (const [pitch, text, from, to] of [[-20, 'Layer 1 of 2', 0, 0], [-20, 'Layer 2 of 2', 1, 1], [-20, 'Whole structure', 0, 16], [20, 'Layer 2 of 2', 1, 1], [20, 'Layer 1 of 2', 0, 0], [20, 'Whole structure', 0, 16]] as const) {
      await attack(alice, pitch);
      expect(lore(alice)[4]).toBe(text);
      expect(sections()[0]!.props).toMatchObject({ from, to });
    }
    expect(previews()[0]).toMatchObject({ x: 10, y: 64, z: 10 });

    // The menu: materials and back, hiding, and who sees it.
    await useIt(alice, (form) => form.press('Materials'), (form) => form.press('Back'), () => undefined);
    expect(forms.some((f) => f.includes('100% built (2 of 2 blocks)') && f.includes('§a1x Stone§r'))).toBe(true);
    await useIt(alice, (form) => form.set('Show the structure', false));
    expect(sections()).toEqual([]);
    expect(lore(alice)).toContain('Hidden');
    await attack(alice);
    expect(bars.at(-1)).toContain('hidden');
    expect(previews()[0]).toMatchObject({ mode: 0 });
    await useIt(alice, (form) => form.set('Show the structure', true));
    expect(sections()).toHaveLength(1);

    // Bob can't find a private structure. A shared one he can pick up with a new plan.
    await useIt(bob, () => undefined);
    expect(forms.at(-1)).not.toContain('Already');
    await useIt(alice, (form) => form.set('Who sees it', 1));
    expect(sections()[0]!.props.shown).toBe(true);
    await useIt(bob, (form) => form.press('Step at 10, 64, 10 (Overworld)'));
    expect(bob.items[0]!.nameTag).toBe('§r§9Step');
    await useIt(bob, (form) => {
      expect(() => form.set('Who sees it', 0)).toThrow();
      form.press('Unlock');
    });
    expect(alice.items[0]!.nameTag).toBe('§r§6Step');
    // Turned, the stairs have to look elsewhere.
    await useIt(bob, (form) => {
      form.press('Turn by 90°');
      form.press('Lock in place');
    });
    expect(previews()[0]).toMatchObject({ yaw: 90, shared: true, locked: true });
    const { x, z } = previews()[0] as { x: number; z: number };
    put(x, 64, z + 1, 'oak_stairs', { weirdo_direction: 0, upside_down_bit: false });
    await run();
    expect(marks().some((m) => m.location.x === x + 0.5 && m.location.z === z + 1.5 && m.props.kind === 1)).toBe(true);
    put(x, 64, z + 1, 'oak_stairs', { weirdo_direction: 2, upside_down_bit: false });
    await run();
    expect(marks().some((m) => m.location.z === z + 1.5)).toBe(false);

    // Nobody near: nothing is there. Then it comes back.
    for (const player of players) player.location.x = 500;
    await run();
    expect(entities).toEqual([]);
    for (const player of players) player.location.x = 10;
    await run();
    expect(sections()).toHaveLength(1);

    // Removed by Bob: Alice has a plan that is not placed.
    await useIt(bob, (form) => form.press('Remove'));
    expect(entities).toEqual([]);
    expect(alice.items[0]!.nameTag).toBe('§r§aStep');
    // A plan that was put elsewhere while the menu was open is left alone.
    const fresh = new Item('bsm_plans:plan');
    alice.items[0] = fresh;
    await useIt(alice, (form) => {
      alice.items[0] = new Item('minecraft:stone', 5);
      form.press('Step');
    });
    expect(alice.items[0]).toMatchObject({ typeId: 'minecraft:stone', lore: [] });
    // The plan was deleted on the web page: a new plan.
    alice.items[0] = fresh;
    fresh.setDynamicProperty('bsm_plans:plan', 99);
    fresh.nameTag = '§r§aGone';
    await run();
    expect(alice.items[0]!.nameTag).toBeUndefined();
  });
});
