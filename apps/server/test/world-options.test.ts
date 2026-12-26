import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { WorldOptionsDto, WorldsDto } from '@bedrock/shared';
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
    expect(await get()).toMatchObject({ inUse: true, rules: null, hardcore: false, spawn: { x: 0, y: null, z: 0 }, seed: '-4470602924717596816', version: '1.26.71.1' });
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
