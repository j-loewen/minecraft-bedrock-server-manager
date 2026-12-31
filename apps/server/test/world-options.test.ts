import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import yazl from 'yazl';
import { CHEAT_RULES, GAME_RULES, RULE_GROUPS, type WorldOptionsDto, type WorldsDto } from '@bedrock/shared';
import { parseLevel, serializeLevel } from '../src/bedrock/level-dat';
import type { AppConfig } from '../src/config';
import type { Compound } from '../src/lib/nbt';
import { client, makeApp, SETUP, waitForState } from './helpers';

let app: FastifyInstance;
let config: AppConfig;
let admin: ReturnType<typeof client>;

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

const ACTIVE = 'Bedrock level';
const list = async () => (await admin.get('/api/worlds')).json<WorldsDto>();
const inWorld = (name: string) => path.join(config.serverDir, 'worlds', name, 'level.dat');
const world = (name: string) => `/api/worlds/${encodeURIComponent(name)}`;

describe('options in level.dat', () => {
  const url = (name = ACTIVE) => `${world(name)}/options`;
  const get = async (name?: string) => (await admin.get(url(name))).json<WorldOptionsDto>();
  const on = (options: WorldOptionsDto) => options.experiments.filter((e) => e.on).map((e) => e.id);

  it('are read, and changed with a restart and a backup', async () => {
    expect(await get()).toMatchObject({ inUse: true, rules: { pvp: true, spawnradius: 10, playerwaypoints: 'everyone' }, difficulty: 'easy', cheats: false, hardcore: false, spawn: { x: 0, y: null, z: 0 }, seed: '-4470602924717596816', version: '1.26.71.1' });
    const { startedAt } = app.bedrock.status();
    const saved = (await admin.patch(url(), { experiments: { gametest: true }, spawn: { x: 100, y: 70, z: -200 } })).json<WorldOptionsDto>();
    expect(on(saved)).toEqual(['gametest']);
    expect(saved.spawn).toEqual({ x: 100, y: 70, z: -200 });
    expect(app.bedrock.status().state).toBe('running');
    expect(app.bedrock.status().startedAt).not.toBe(startedAt);
    expect((await list()).backups).toMatchObject([{ kind: 'before-change' }]);
    expect((await admin.get('/api/activity')).json().entries[0]).toMatchObject({ action: 'world_options', params: { changes: 'gametest=1, SpawnX=100, SpawnY=70, SpawnZ=-200' } });
    // The same again changes nothing: no restart, no backup.
    const again = app.bedrock.status().startedAt;
    await admin.patch(url(), { experiments: { gametest: true } });
    expect(app.bedrock.status().startedAt).toBe(again);
    expect((await list()).backups).toHaveLength(1);
  });

  it('have the game mode, unless the settings force one', async () => {
    expect(await get()).toMatchObject({ gameMode: 'survival', forcedGameMode: null });
    await admin.post(`${world(ACTIVE)}/duplicate`, { name: 'Copy' });
    for (const [gameMode, value] of [['creative', 1], ['adventure', 2], ['spectator', 6], ['survival', 0]] as const) {
      expect((await admin.patch(url('Copy'), { gameMode })).json()).toMatchObject({ gameMode });
      expect(parseLevel(fs.readFileSync(inWorld('Copy'))).root.entries.get('GameType')).toEqual({ type: 'int', value });
    }
    expect((await admin.patch(url('Copy'), { gameMode: 'default' })).statusCode).toBe(400);
    await admin.patch('/api/settings', { changes: { gamemode: 'adventure', 'force-gamemode': 'true' } });
    expect(await get('Copy')).toMatchObject({ gameMode: 'survival', forcedGameMode: 'adventure' });
  });

  it('keep everything else as it was', async () => {
    await admin.post(`${world(ACTIVE)}/duplicate`, { name: 'Copy' });
    const before = fs.readFileSync(inWorld('Copy'));
    expect(await get('Copy')).toMatchObject({ inUse: false, rules: { pvp: true, keepinventory: false, spawnradius: 10 } });
    await admin.patch(url('Copy'), { rules: { pvp: false, spawnradius: 5 }, hardcore: true, experiments: { voxel_shapes: true } });
    expect(await get('Copy')).toMatchObject({ rules: { pvp: false, spawnradius: 5 }, hardcore: true });
    const back = await admin.patch(url('Copy'), { rules: { pvp: true, spawnradius: 10 }, hardcore: false, experiments: { voxel_shapes: false } });
    expect(on(back.json())).toEqual([]);
    const level = parseLevel(fs.readFileSync(inWorld('Copy')));
    const experiments = level.root.entries.get('experiments') as Compound;
    // Once used, a world remembers it.
    expect([...experiments.entries]).toEqual([
      ['experiments_ever_used', { type: 'byte', value: 1 }],
      ['saved_with_toggled_experiments', { type: 'byte', value: 0 }],
      ['voxel_shapes', { type: 'byte', value: 0 }],
    ]);
    experiments.entries.delete('voxel_shapes');
    experiments.entries.set('experiments_ever_used', { type: 'byte', value: 0 });
    expect(serializeLevel(level).equals(before)).toBe(true);
  });

  it('refuse what is unknown, and damaged files', async () => {
    await admin.post(`${world(ACTIVE)}/duplicate`, { name: 'Copy' });
    for (const bad of [{ rules: { nonsense: true } }, { rules: { pvp: 1 } }, { rules: { IsHardcore: true } }, { experiments: { nonsense: true } }, { experiments: { experiments_ever_used: true } }, { spawn: { x: 1.5, y: 0, z: 0 } }]) {
      expect((await admin.patch(url('Copy'), bad)).statusCode, JSON.stringify(bad)).toBe(400);
    }
    const good = fs.readFileSync(inWorld('Copy'));
    for (const damaged of [Buffer.alloc(0), good.subarray(0, 60), Buffer.concat([good, Buffer.from('x')])]) {
      fs.writeFileSync(inWorld('Copy'), damaged);
      expect((await admin.get(url('Copy'))).json().error).toBe('file_damaged');
      expect((await admin.patch(url('Copy'), { hardcore: true })).json().error).toBe('file_damaged');
      expect(fs.readFileSync(inWorld('Copy')).equals(damaged)).toBe(true);
    }
    expect((await admin.get(url('Nope'))).json().error).toBe('world_not_found');
  });
});

describe('game rules of the world in use', () => {
  it('are changed at once, without a restart or a backup', async () => {
    const { startedAt } = app.bedrock.status();
    const url = `${world(ACTIVE)}/options`;
    const saved = await admin.patch(url, { rules: { pvp: false, spawnradius: 5, keepinventory: false } });
    expect(saved.json()).toMatchObject({ rules: { pvp: false, spawnradius: 5 } });
    expect(app.bedrock.status().startedAt).toBe(startedAt);
    expect((await list()).backups).toEqual([]);
    expect((await admin.get('/api/activity')).json().entries[0]).toMatchObject({ params: { changes: 'pvp=false, spawnradius=5' } });
    // Refused before anything else is changed.
    for (const rules of [{ nonsense: true }, { pvp: 1 }, { playerwaypoints: true }, { constructor: true }]) {
      expect((await admin.patch(url, { rules, hardcore: true })).statusCode, JSON.stringify(rules)).toBe(400);
    }
    expect((await admin.get(url)).json()).toMatchObject({ hardcore: false });
    await admin.post('/api/server/stop');
    await waitForState(app, 'stopped');
    // From the file again, which the fake server does not write.
    expect((await admin.get(url)).json()).toMatchObject({ inUse: false, rules: { pvp: true } });
  });
});

describe('groups of game rules', () => {
  it('have every rule once', () => {
    const grouped: string[] = Object.values(RULE_GROUPS).flat();
    expect(new Set(grouped).size).toBe(grouped.length);
    expect([...GAME_RULES, ...CHEAT_RULES].filter((rule) => !grouped.includes(rule))).toEqual([]);
  });
});

describe('difficulty and cheats', () => {
  const settings = async (name: string) => {
    const { difficulty, cheats } = (await admin.get(`${world(name)}/options`)).json<WorldOptionsDto>();
    return [difficulty, cheats];
  };
  const set = (name: string, options: object) => admin.patch(`${world(name)}/options`, options);
  const inFile = () => ['difficulty', 'allow-cheats'].map((key) => app.bedrock.properties().get(key));
  const copy = (name: string) => admin.post(`${world(ACTIVE)}/duplicate`, { name });

  it('come and go with the world', async () => {
    await copy('Creative');
    // A copy has those of the original.
    expect(await settings('Creative')).toEqual(['easy', false]);
    await set('Creative', { difficulty: 'peaceful', cheats: true });
    expect(await settings('Creative')).toEqual(['peaceful', true]);
    expect(inFile()).toEqual(['easy', 'false']);
    const { startedAt } = app.bedrock.status();
    await set(ACTIVE, { difficulty: 'hard' });
    expect(app.bedrock.status().startedAt).toBe(startedAt);
    expect(app.bedrock.status().restartNeeded).toBe(false);
    expect(app.bedrock.logLines().some((l) => l.text === 'changesetting difficulty hard')).toBe(true);

    await admin.post(`${world('Creative')}/activate`);
    expect(inFile()).toEqual(['peaceful', 'true']);
    expect(await settings(ACTIVE)).toEqual(['hard', false]);
    // The Settings page changes those of the active world.
    await admin.patch('/api/settings', { changes: { difficulty: 'normal' } });
    await admin.post(`${world(ACTIVE)}/activate`);
    expect(inFile()).toEqual(['hard', 'false']);
    expect(await settings('Creative')).toEqual(['normal', true]);
  });

  it('are on while rules that need them are changed', async () => {
    const sent = () => app.bedrock.logLines().map((l) => l.text).filter((text) => /^(changesetting|gamerule) /.test(text));
    await set(ACTIVE, { cheats: true, rules: { keepinventory: true } });
    expect(sent()).toEqual(['changesetting allow-cheats true', 'gamerule keepinventory true']);
    await set(ACTIVE, { cheats: false, rules: { keepinventory: false } });
    expect(sent().slice(2)).toEqual(['gamerule keepinventory false', 'changesetting allow-cheats false']);
  });

  it('do not reach the running world when another one is chosen in the settings', async () => {
    await copy('Creative');
    await set('Creative', { cheats: true });
    await admin.patch('/api/settings', { changes: { 'level-name': 'Creative' } });
    expect(inFile()).toEqual(['easy', 'true']);
    expect(app.bedrock.status().restartNeeded).toBe(true);
    expect(app.bedrock.logLines().some((l) => l.text.startsWith('changesetting'))).toBe(false);
    await admin.patch('/api/settings', { changes: { 'level-name': ACTIVE } });
    expect(inFile()).toEqual(['easy', 'false']);
    expect(app.bedrock.status().restartNeeded).toBe(false);
    // Changed together with the world: meant for that one.
    await admin.patch('/api/settings', { changes: { 'level-name': 'Creative', difficulty: 'hard' } });
    expect(inFile()).toEqual(['hard', 'true']);
    expect(await settings(ACTIVE)).toEqual(['easy', false]);
  });

  it('follow a new name, and are not kept for a new world with the old one', async () => {
    await copy('Other');
    await set('Other', { cheats: true });
    await admin.post(`${world('Other')}/rename`, { name: 'Renamed' });
    expect(await settings('Renamed')).toEqual(['easy', true]);
    await set(ACTIVE, { difficulty: 'hard' });
    await admin.post(`${world(ACTIVE)}/rename`, { name: 'Main' });
    expect(await settings('Main')).toEqual(['hard', false]);
    await admin.delete(world('Renamed'));
    await admin.post('/api/worlds', { name: 'Renamed', seed: '' });
    expect(inFile()).toEqual(['easy', 'false']);
    expect((await set('Main', { difficulty: 'impossible' })).statusCode).toBe(400);
  });

  it('start with the defaults in a new world, whatever the one before has', async () => {
    await set(ACTIVE, { difficulty: 'hard', cheats: true, rules: { pvp: false } });
    await admin.patch('/api/settings', { changes: { gamemode: 'creative' } });
    await admin.post('/api/worlds', { name: 'New' });
    expect((await list()).worlds.find((w) => w.name === 'New')).toMatchObject({ active: true, gameMode: 'survival', difficulty: 'easy', noAchievements: [] });
    expect((await admin.get(`${world('New')}/options`)).json()).toMatchObject({ cheats: false, rules: { pvp: true } });
    // The other world keeps its own.
    expect(await settings(ACTIVE)).toEqual(['hard', true]);
    // Forced for the whole server: also in new worlds.
    await admin.patch('/api/settings', { changes: { gamemode: 'adventure', 'force-gamemode': 'true' } });
    await admin.post('/api/worlds', { name: 'Forced' });
    expect((await list()).worlds.find((w) => w.name === 'Forced')).toMatchObject({ gameMode: 'adventure' });
  });

  it('of uploaded worlds are those they were set up with', async () => {
    const upload = async (query: string, difficulty: number, cheats: number, extra: string[] = []) => {
      const level = parseLevel(fs.readFileSync(inWorld(ACTIVE)));
      level.root.entries.set('Difficulty', { type: 'int', value: difficulty });
      level.root.entries.set('cheatsEnabled', { type: 'byte', value: cheats });
      const file = new yazl.ZipFile();
      file.addBuffer(serializeLevel(level), 'level.dat');
      for (const name of ['db/CURRENT', ...extra]) file.addBuffer(Buffer.from('x'), name);
      file.end();
      const chunks: Buffer[] = [];
      for await (const chunk of file.outputStream) chunks.push(chunk as Buffer);
      return admin.upload(`/api/worlds/upload?${query}`, Buffer.concat(chunks));
    };
    await set(ACTIVE, { cheats: true });
    await upload('name=Up', 3, 0);
    expect(await settings('Up')).toEqual(['hard', false]);
    await admin.post(`${world('Up')}/activate`);
    expect(inFile()).toEqual(['hard', 'false']);
    expect(await settings(ACTIVE)).toEqual(['easy', true]);
    // In place of a world: the one in use, and another.
    expect((await upload('replace=Up', 0, 1)).statusCode).toBe(201);
    expect(inFile()).toEqual(['peaceful', 'true']);
    expect((await upload('replace=Up', 2, 0, ['db/broken'])).json().error).toBe('world_start_failed');
    expect(inFile()).toEqual(['peaceful', 'true']);
    await upload(`replace=${encodeURIComponent(ACTIVE)}`, 2, 0);
    expect(await settings(ACTIVE)).toEqual(['normal', false]);
  });

  it('come back when the server can not start with the other world', async () => {
    await copy('Broken');
    await set('Broken', { cheats: true, difficulty: 'hard' });
    fs.writeFileSync(path.join(config.serverDir, 'worlds', 'Broken', 'db', 'broken'), '');
    expect((await admin.post(`${world('Broken')}/activate`)).json().error).toBe('world_start_failed');
    await waitForState(app, 'running');
    expect(app.bedrock.activeWorld()).toBe(ACTIVE);
    expect(inFile()).toEqual(['easy', 'false']);
    expect(await settings('Broken')).toEqual(['hard', true]);
  });
});

describe('the name in level.dat', () => {
  const nameOf = (name: string) => {
    const tag = parseLevel(fs.readFileSync(inWorld(name))).root.entries.get('LevelName');
    return tag?.type === 'string' ? tag.bytes.toString() : null;
  };

  it('is the name of the world, which players see in the list of LAN games', async () => {
    await admin.post(`${world(ACTIVE)}/duplicate`, { name: 'Copy' });
    expect(nameOf('Copy')).toBe('Copy');
    const saved = fs.statSync(inWorld('Copy')).mtimeMs;
    await admin.post(`${world('Copy')}/rename`, { name: 'Käse' });
    expect(nameOf('Käse')).toBe('Käse');
    expect(Math.abs(fs.statSync(inWorld('Käse')).mtimeMs - saved)).toBeLessThan(5);
    await admin.post(`${world(ACTIVE)}/rename`, { name: 'Main' });
    expect(nameOf('Main')).toBe('Main');
  });

  it('is put right when the server starts', async () => {
    await admin.post('/api/server/stop');
    await waitForState(app, 'stopped');
    const level = parseLevel(fs.readFileSync(inWorld(ACTIVE)));
    level.root.entries.set('LevelName', { type: 'string', bytes: Buffer.from('Old') });
    fs.writeFileSync(inWorld(ACTIVE), serializeLevel(level));
    await admin.post('/api/server/start');
    await waitForState(app, 'running');
    expect(nameOf(ACTIVE)).toBe(ACTIVE);
  });
});

describe('the list of worlds', () => {
  const facts = async (name = ACTIVE) => {
    const { gameMode, difficulty, noAchievements } = (await list()).worlds.find((w) => w.name === name)!;
    return { gameMode, difficulty, noAchievements };
  };

  it('tells game mode, difficulty and why there are no achievements', async () => {
    await admin.post(`${world(ACTIVE)}/duplicate`, { name: 'Copy' });
    expect(await facts()).toEqual({ gameMode: 'survival', difficulty: 'easy', noAchievements: [] });
    // Creative counts for the active world only, and only when it is forced.
    await admin.patch('/api/settings', { changes: { gamemode: 'creative' } });
    expect(await facts()).toMatchObject({ gameMode: 'survival', noAchievements: [] });
    await admin.patch('/api/settings', { changes: { 'force-gamemode': 'true' } });
    expect(await facts()).toMatchObject({ gameMode: 'creative', noAchievements: ['creative'] });

    expect(await facts('Copy')).toEqual({ gameMode: 'survival', difficulty: 'easy', noAchievements: [] });
    await admin.patch(`${world('Copy')}/options`, { cheats: true, difficulty: 'hard', experiments: { gametest: true } });
    expect(await facts('Copy')).toEqual({ gameMode: 'survival', difficulty: 'hard', noAchievements: ['cheats', 'experiments'] });
    const level = parseLevel(fs.readFileSync(inWorld('Copy')));
    level.root.entries.set('hasBeenLoadedInCreative', { type: 'byte', value: 1 });
    fs.writeFileSync(inWorld('Copy'), serializeLevel(level));
    // Switched off again: an experiment still counts, and what Minecraft noted.
    await admin.patch(`${world('Copy')}/options`, { cheats: false, experiments: { gametest: false } });
    expect((await facts('Copy')).noAchievements).toEqual(['locked', 'experiments']);

    fs.writeFileSync(inWorld('Copy'), 'damaged');
    expect(await facts('Copy')).toEqual({ gameMode: null, difficulty: 'hard', noAchievements: null });
  });

  it('counts the players on the allowlist', async () => {
    const count = () => app.bedrock.status().allowListCount;
    expect(count()).toBe(0);
    await admin.post('/api/players/allowlist', { name: 'Steve', ignoresPlayerLimit: false });
    expect(count()).toBe(1);
  });
});
