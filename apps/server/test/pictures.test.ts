import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { AddonsDto, PicturesDto, WorldsDto } from '@bedrock/shared';
import type { AppConfig } from '../src/config';
import { imageInfo } from '../src/lib/image-size';
import { extractZip } from '../src/lib/zip';
import { client, makeApp, SETUP, waitForState } from './helpers';
import { fakeForms, type Answer } from './forms';

/** The start of an image: enough for its size, which is all the server looks at. */
function png(width: number, height: number): Buffer {
  const data = Buffer.alloc(33);
  data.write('\x89PNG\r\n\x1a\n\0\0\0\rIHDR', 'latin1');
  data.writeUInt32BE(width, 16);
  data.writeUInt32BE(height, 20);
  return data;
}
function jpeg(width: number, height: number): Buffer {
  const sof = Buffer.from([0xff, 0xc2, 0, 11, 8, 0, 0, 0, 0, 1, 1, 0x11, 0]);
  sof.writeUInt16BE(height, 5);
  sof.writeUInt16BE(width, 7);
  // First a segment with something in it that looks like a size.
  return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 6, 0xff, 0xc0, 0, 1]), sof]);
}

describe('images', () => {
  it('are known by their content', () => {
    expect(imageInfo(png(30, 20))).toEqual({ type: 'png', width: 30, height: 20 });
    expect(imageInfo(jpeg(300, 200))).toEqual({ type: 'jpeg', width: 300, height: 200 });
    for (const bad of [Buffer.alloc(0), Buffer.from('GIF89a, and more text than that'), png(0, 5), png(5, 5).subarray(0, 20), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])]) expect(imageInfo(bad)).toBeNull();
  });
});

describe('picture frames', () => {
  let app: FastifyInstance;
  let config: AppConfig;
  let admin: ReturnType<typeof client>;
  const WORLD = 'Bedrock level';
  const url = `/api/worlds/${encodeURIComponent(WORLD)}/pictures`;

  beforeEach(async () => {
    ({ app, config } = await makeApp());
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
  const on = (value: boolean) => admin.put(url, { on: value });
  const stop = async () => {
    await admin.post('/api/server/stop');
    await waitForState(app, 'stopped');
  };
  const start = async () => {
    await admin.post('/api/server/start');
    await waitForState(app, 'running');
  };
  const version = () => json('behavior_packs/bsm_pictures/manifest.json').header.version as number[];
  const list = () => json('resource_packs/bsm_pictures/render_controllers/picture.render_controllers.json').render_controllers['controller.render.bsm_pictures'].arrays.textures['Array.pictures'];

  it('come with the next start of a running server', async () => {
    expect((await admin.get(url)).json()).toEqual({ on: false, pictures: [] });
    expect((await add('Cat', png(30, 20))).statusCode).toBe(201);
    expect(app.bedrock.status().restartNeeded).toBe(false);
    expect((await on(true)).json<PicturesDto>()).toEqual({ on: true, pictures: [{ id: 1, name: 'Cat', width: 30, height: 20 }] });
    expect(app.bedrock.status()).toMatchObject({ state: 'running', restartNeeded: true });
    expect(fs.existsSync(file('behavior_packs/bsm_pictures'))).toBe(false);

    await stop();
    await start();
    expect(app.bedrock.status().restartNeeded).toBe(false);
    const [behavior, resource] = [json('behavior_packs/bsm_pictures/manifest.json'), json('resource_packs/bsm_pictures/manifest.json')];
    expect(json('world_behavior_packs.json')).toEqual([{ pack_id: behavior.header.uuid, version: behavior.header.version }]);
    expect(json('world_resource_packs.json')).toEqual([{ pack_id: resource.header.uuid, version: resource.header.version }]);
    expect(behavior.dependencies[0]).toEqual({ uuid: resource.header.uuid, version: resource.header.version });
    const ids = [behavior, resource].flatMap((m) => [m.header.uuid, ...m.modules.map((x: { uuid: string }) => x.uuid)]);
    expect(new Set(ids).size).toBe(5);
    for (const id of ids) expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[45][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(list()).toEqual(['Texture.missing', 'Texture.p1']);
    expect(fs.readFileSync(file('resource_packs/bsm_pictures/textures/bsm_pictures/1.png'))).toEqual(png(30, 20));
    expect((await admin.get(`${url}/1/image`)).headers['content-type']).toBe('image/png');

    // Nothing changed: the packs stay as they are, or every player would download them again.
    const before = version();
    await stop();
    await start();
    expect(version()).toEqual(before);
  });

  it('get a new version with each change, and never use an id again', async () => {
    await stop();
    await on(true);
    const versions = [version()];
    await add('Cat', png(30, 20));
    versions.push(version());
    await add('Dog', jpeg(20, 30));
    versions.push(version());
    expect((await admin.patch(`${url}/2`, { name: ' "Dog" ' })).json<PicturesDto>().pictures[1]).toMatchObject({ id: 2, name: '"Dog"' });
    await admin.delete(`${url}/2`);
    await add('Bird', jpeg(10, 10));
    versions.push(version());
    expect(versions).toEqual([...versions].sort((a, b) => a[1]! - b[1]! || a[2]! - b[2]!));
    expect(new Set(versions.map(String)).size).toBe(4);
    // Minecraft ignores packs with more.
    expect(Math.max(...versions.flat())).toBeLessThan(65_536);
    expect(list()).toEqual(['Texture.missing', 'Texture.p1', 'Texture.missing', 'Texture.p3']);
    expect(fs.readdirSync(file('pictures')).sort()).toEqual(['1.png', '3.jpg', 'pictures.json']);
    expect((await admin.get(`${url}/2/image`)).json().error).toBe('picture_not_found');
    expect((await admin.delete(`${url}/2`)).json().error).toBe('picture_not_found');
  });

  it('have versions that Minecraft takes, also late in the day', async () => {
    await stop();
    vi.useFakeTimers({ now: new Date('2026-12-28T23:59:59Z'), toFake: ['Date'] });
    try {
      await on(true);
    } finally {
      vi.useRealTimers();
    }
    expect(version()).toEqual([1, 20815, 43199]);
  });

  it('are switched off after a backup, and keep their images', async () => {
    await stop();
    await add('Cat', png(30, 20));
    await on(true);
    await on(false);
    expect(json('world_behavior_packs.json')).toEqual([]);
    expect(json('world_resource_packs.json')).toEqual([]);
    expect((await admin.get('/api/worlds')).json<WorldsDto>().backups.map((b) => b.kind)).toEqual(['before-change']);
    expect((await admin.get(url)).json<PicturesDto>().pictures).toHaveLength(1);
  });

  it('refuse other files and too much of them', async () => {
    const send = async (data: Buffer) => (await add('x', data)).json().error;
    expect(await send(Buffer.from('nothing'))).toBe('picture_invalid');
    expect(await send(png(1025, 10))).toBe('picture_invalid');
    expect(await send(Buffer.concat([png(10, 10), Buffer.alloc(10 * 1024 * 1024)]))).toBe('too_large');
    expect((await add('a\nb', png(1, 1))).json().error).toBe('single_line');
    expect((await admin.upload('/api/worlds/nope/pictures/upload?name=x', png(1, 1))).json().error).toBe('world_not_found');
    const picture = (id: number) => ({ id, name: 'x', type: 'png', width: 1024, height: 1024 });
    await add('x', png(1, 1));
    fs.writeFileSync(file('pictures/pictures.json'), JSON.stringify({ ...json('pictures/pictures.json'), nextId: 65, pictures: Array.from({ length: 64 }, (_, i) => picture(i + 1)) }));
    expect(await send(png(1, 1))).toBe('pictures_full');
  });

  it('do not keep the server from starting when their list is damaged', async () => {
    await on(true);
    await stop();
    fs.writeFileSync(file('pictures/pictures.json'), '{"on":true,"pictures":[{"id":"../../x"}]}');
    expect((await admin.get(url)).json().error).toBe('file_damaged');
    await start();
    expect(app.bedrock.logLines().some((l) => l.level === 'error' && l.text.includes('pictures.json'))).toBe(true);
  });

  it('are not among the add-ons, whose changes leave them alone', async () => {
    await stop();
    await on(true);
    const addons = (await admin.get('/api/addons')).json<AddonsDto>();
    expect(addons.packs).toEqual([]);
    expect(addons.worlds[0]).toMatchObject({ behavior: [], resource: [] });
    await admin.put(`/api/addons/worlds/${encodeURIComponent(WORLD)}`, { behavior: [], resource: [] });
    expect(json('world_behavior_packs.json')).toHaveLength(1);
  });

  it('are in backups and copies made while the server runs', async () => {
    await add('Cat', png(30, 20));
    await admin.post(`/api/worlds/${encodeURIComponent(WORLD)}/duplicate`, { name: 'Copy' });
    expect(fs.readFileSync(file('pictures/1.png', 'Copy'))).toEqual(png(30, 20));
    await admin.post(`/api/worlds/${encodeURIComponent(WORLD)}/backup`);
    const [backup] = fs.readdirSync(path.join(config.dataDir, 'backups'));
    const dir = fs.mkdtempSync(path.join(config.dataDir, 'unpacked-'));
    await extractZip(path.join(config.dataDir, 'backups', backup!), dir, { maxBytes: 1e6, maxEntries: 100 });
    expect(fs.existsSync(path.join(dir, 'pictures/1.png'))).toBe(true);
  });
});

/** The script inside Minecraft, with stand-ins for the game. */
describe('the script of the picture frames', () => {
  const handlers: Record<string, (event: unknown) => void> = {};
  /** What the player answers to the forms, in turn. */
  const answers: Answer[] = [];
  const on = (name: string) => ({ subscribe: (handler: (event: unknown) => void) => (handlers[name] = handler) });
  const late: (() => void)[] = [];
  const tick = async () => late.splice(0).forEach((work) => work());
  class Player {
    typeId = 'minecraft:player';
    id = 'p';
    mode = 'Survival';
    hand: { typeId: string; amount: number } | undefined = { typeId: 'bsm_pictures:frame', amount: 2 };
    getGameMode = () => this.mode;
    getComponent = () => ({ getEquipment: () => this.hand && { ...this.hand }, setEquipment: (_: string, item: typeof this.hand) => (this.hand = item) });
  }
  class Picture {
    typeId = 'bsm_pictures:picture';
    isValid = true;
    yaw = 0;
    props: Record<string, number> = { 'bsm_pictures:picture': 0, 'bsm_pictures:yaw': 0, 'bsm_pictures:width': 1, 'bsm_pictures:height': 1 };
    constructor(public location: { x: number; y: number; z: number }) {}
    dimension = dimension;
    getProperty = (key: string) => this.props[key];
    // As in the game: it can be read one tick later.
    setProperty = (key: string, value: number) => late.push(() => (this.props[key] = value));
    setRotation = ({ y }: { y: number }) => (this.yaw = y);
    teleport = (location: typeof this.location, { rotation }: { rotation: { y: number } }) => {
      this.location = location;
      this.yaw = rotation.y;
    };
    remove = () => (this.isValid = false);
  }
  const spawned: Picture[] = [];
  const items: unknown[] = [];
  const dimension = {
    spawnEntity: (_: string, at: Picture['location']) => {
      const picture = new Picture(at);
      spawned.push(picture);
      return picture;
    },
    spawnItem: (item: unknown) => items.push(item),
  };
  const settle = () => new Promise((r) => setTimeout(r, 5)).then(tick);

  it('hangs, changes and takes down pictures', async () => {
    let use: (event: unknown) => void = () => undefined;
    vi.doMock('@minecraft/server', () => ({
      EntityComponentTypes: { Equippable: 'minecraft:equippable' },
      EquipmentSlot: { Mainhand: 'Mainhand' },
      GameMode: { Adventure: 'Adventure', Spectator: 'Spectator', Creative: 'Creative', Survival: 'Survival' },
      ItemStack: class {
        constructor(public typeId: string, public amount: number) {}
      },
      Player,
      system: { beforeEvents: { startup: on('startup') }, run: (work: () => void) => work(), waitTicks: tick },
      world: { afterEvents: { playerInteractWithEntity: on('interact'), entityHitEntity: on('hit') } },
    }));
    vi.doMock('@minecraft/server-ui', () => fakeForms(answers, []));
    const script = path.resolve(import.meta.dirname, '../features/pictures/pack/behavior/scripts/main.js');
    vi.doMock(path.join(path.dirname(script), 'pictures.js'), () => ({ pack: 'x', pictures: [{ id: 7, name: 'Cat', width: 200, height: 100, icon: 'x' }] }));
    await import(pathToFileURL(script).href);
    handlers.startup!({ itemComponentRegistry: { registerCustomComponent: (_: string, c: { onUseOn: typeof use }) => (use = c.onUseOn) } });

    const player = new Player();
    const block = { x: 10, y: 64, z: -5, dimension };
    use({ source: player, block, blockFace: 'Up' });
    expect(spawned).toHaveLength(0);

    // A picture twice as wide as high, 4 blocks long, on the east side of a block.
    answers.push((form) => form.press('Cat'), (form) => {
      for (const size of [9, 2, 4]) form.set('Longer side, in blocks', size);
    });
    use({ source: player, block, blockFace: 'East' });
    await settle();
    const [picture] = spawned;
    expect(player.hand?.amount).toBe(1);
    expect(picture).toMatchObject({ yaw: 270, props: { 'bsm_pictures:picture': 7, 'bsm_pictures:width': 4, 'bsm_pictures:height': 2 } });
    expect(picture!.location).toEqual({ x: 11 + 1 / 32, y: 64.6, z: -4 });

    // Back to 1 block: it is where it was hung.
    answers.push((form) => form.set('Longer side, in blocks', 1));
    handlers.interact!({ player, target: picture });
    await settle();
    expect(picture!.props['bsm_pictures:height']).toBe(0.5);
    expect(picture!.location.y).toBeCloseTo(64.1);
    expect(picture!.location.z).toBe(-4.5);

    // Closing the list of pictures changes nothing.
    answers.push((form) => form.press('Change the picture'), () => undefined);
    handlers.interact!({ player, target: picture });
    await settle();
    expect(answers).toEqual([]);
    expect(picture!.props['bsm_pictures:picture']).toBe(7);

    player.mode = 'Adventure';
    handlers.hit!({ damagingEntity: player, hitEntity: picture });
    expect(picture!.isValid).toBe(true);
    player.mode = 'Survival';
    handlers.hit!({ damagingEntity: player, hitEntity: picture });
    expect(picture!.isValid).toBe(false);
    expect(items).toMatchObject([{ typeId: 'bsm_pictures:frame', amount: 1 }]);
    // The last frame is used up; cancelling the menu leaves an empty one on the wall.
    use({ source: player, block, blockFace: 'North' });
    await settle();
    expect(player.hand).toBeUndefined();
    expect(spawned[1]).toMatchObject({ isValid: true, yaw: 180 });
  });
});
