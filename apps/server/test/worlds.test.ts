import fs from 'node:fs';
import path from 'node:path';
import yazl from 'yazl';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { WorldsDto } from '@bedrock/shared';
import type { AppConfig } from '../src/config';
import { extractZip } from '../src/lib/zip';
import { client, makeApp, SETUP, waitFor, waitForState } from './helpers';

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
const inWorld = (world: string, file = 'level.dat') => path.join(config.serverDir, 'worlds', world, file);
const read = (world: string, file?: string) => fs.readFileSync(inWorld(world, file), 'utf8');
const running = () => waitForState(app, 'running');
const world = (name: string) => `/api/worlds/${encodeURIComponent(name)}`;

async function zip(files: Record<string, string>): Promise<Buffer> {
  const file = new yazl.ZipFile();
  for (const [name, content] of Object.entries(files)) file.addBuffer(Buffer.from(content), name);
  file.end();
  const chunks: Buffer[] = [];
  for await (const chunk of file.outputStream) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}
const worldZip = (level = 'uploaded', extra: Record<string, string> = {}) => zip({ 'level.dat': level, 'db/CURRENT': 'x', 'levelname.txt': 'From: my phone', ...extra });

async function unpack(content: Buffer) {
  const dir = fs.mkdtempSync(path.join(config.dataDir, 'unpacked-'));
  fs.writeFileSync(`${dir}.zip`, content);
  await extractZip(`${dir}.zip`, dir, { maxBytes: 1e6, maxEntries: 100 });
  return (file: string) => fs.readFileSync(path.join(dir, file), 'utf8');
}

describe('worlds', () => {
  it('are created, switched, renamed, duplicated and deleted', async () => {
    expect((await list()).worlds).toMatchObject([{ name: ACTIVE, active: true }]);
    expect((await admin.post('/api/worlds', { name: 'Second.World', seed: '42' })).statusCode).toBe(201);
    expect(app.bedrock.status()).toMatchObject({ state: 'running', worldName: 'Second.World', restartNeeded: false });
    expect(read('Second.World')).toContain('seed 42');
    expect((await admin.post('/api/worlds', { name: 'second.world' })).json().error).toBe('world_exists');
    for (const name of ['../x', 'a/b', '..', '.hidden', 'a\nb', '']) expect((await admin.post('/api/worlds', { name })).statusCode, name).toBe(400);

    expect((await admin.delete(world('Second.World'))).json().error).toBe('world_active');
    await admin.post(`${world('Second.World')}/backup`);
    // The world in use: the server is stopped for it and goes on with the new name.
    expect((await admin.post(`${world('Second.World')}/rename`, { name: 'Renamed' })).statusCode).toBe(204);
    expect(app.bedrock.status()).toMatchObject({ state: 'running', worldName: 'Renamed' });
    expect((await list()).backups).toMatchObject([{ world: 'Renamed', kind: 'manual' }]);

    expect((await admin.post(`${world('Renamed')}/duplicate`, { name: 'Copy' })).statusCode).toBe(204);
    expect(read('Copy')).toContain('seed 42');
    expect(read('Copy', 'levelname.txt')).toBe('Copy');

    expect((await admin.post(`${world(ACTIVE)}/activate`)).statusCode).toBe(204);
    expect(app.bedrock.status()).toMatchObject({ state: 'running', worldName: ACTIVE });
    expect((await admin.delete(world('Copy'))).statusCode).toBe(204);
    const { worlds, backups } = await list();
    expect(worlds.map((w) => w.name)).toEqual([ACTIVE, 'Renamed']);
    expect(backups[0]).toMatchObject({ world: 'Copy', kind: 'before-delete' });
    // It comes back from its backup.
    expect((await admin.post(`/api/backups/${encodeURIComponent(backups[0]!.id)}/restore`)).statusCode).toBe(204);
    expect(read('Copy')).toContain('seed 42');
    expect((await admin.delete(world('../server'))).json().error).toBe('world_not_found');
  });

  it('stay off when the server is off', async () => {
    await admin.post('/api/server/stop');
    await waitForState(app, 'stopped');
    await admin.post('/api/worlds', { name: 'Later' });
    expect(app.bedrock.status()).toMatchObject({ state: 'stopped', worldName: 'Later' });
    expect((await list()).worlds[0]).toMatchObject({ name: 'Later', active: true, size: null });
  });

  it('are downloaded while the server runs, in the saved state', async () => {
    const res = await admin.get(`${world(ACTIVE)}/download`);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-disposition']).toContain('Bedrock level.mcworld');
    const file = await unpack(res.rawPayload);
    // The fake server writes on after the save; that is not part of it.
    expect(read(ACTIVE, 'db/CURRENT')).toBe('MANIFEST-000001\nlater');
    expect(file('db/CURRENT')).toBe('MANIFEST-000001\n');
    expect(file('levelname.txt')).toBe(ACTIVE);
    await waitFor(() => fs.readdirSync(path.join(config.dataDir, '.work')).length === 0);
    expect(app.bedrock.logLines().some((l) => l.text.includes('CURRENT:'))).toBe(false);
  });

  it('are uploaded as new ones, named by the file', async () => {
    expect((await admin.upload('/api/worlds/upload?file=a.mcworld', await worldZip())).json()).toEqual({ name: 'From my phone' });
    expect((await admin.upload('/api/worlds/upload?file=a.mcworld', await worldZip())).json()).toEqual({ name: 'From my phone (2)' });
    // Packed with its folder, and without a name inside.
    const nested = await zip({ 'x/level.dat': 'nested', 'x/db/CURRENT': 'x' });
    expect((await admin.upload('/api/worlds/upload?file=Old%20one.zip', nested)).json()).toEqual({ name: 'Old one' });
    expect(read('Old one')).toBe('nested');
    expect(app.bedrock.status().worldName).toBe(ACTIVE);
  });

  it('are not taken from other files', async () => {
    const send = async (body: Buffer, query = '') => (await admin.upload(`/api/worlds/upload${query}`, body)).json().error;
    expect(await send(Buffer.from('no zip'))).toBe('world_invalid');
    expect(await send(await zip({ 'readme.txt': 'x' }))).toBe('world_invalid');
    expect(await send(await zip({ 'level.dat': 'x' }))).toBe('world_invalid');
    expect(await send(await zip({ 'level.dat': 'x', 'region/r.0.0.mca': 'x' }))).toBe('world_java');
    expect(await send(await zip({ 'a/level.dat': 'x', 'a/db/x': 'x', 'b/level.dat': 'x', 'b/db/x': 'x' }))).toBe('world_invalid');
    const evil = Buffer.from((await worldZip('x', { 'aa/evil.txt': 'x' })).toString('latin1').replaceAll('aa/evil.txt', '../evil.txt'), 'latin1');
    expect(await send(evil)).toBe('world_invalid');
    config.maxUploadBytes = 200;
    expect(await send(Buffer.alloc(300))).toBe('too_large');
    expect(await send(await worldZip('x'.repeat(5000)))).toBe('too_large');
    config.maxUploadBytes = 1000;
    expect(await send(await worldZip('x'.repeat(50_000)))).toBe('world_invalid');
    config.maxUploadBytes = 1e6;
    expect(await send(await worldZip(), '?replace=nothing')).toBe('world_not_found');
    expect((await list()).worlds).toHaveLength(1);
    expect(fs.readdirSync(path.join(config.dataDir, '.work'))).toEqual([]);
  });

  it('are replaced after a backup, and put back if the server does not start', async () => {
    const before = read(ACTIVE);
    const url = `/api/worlds/upload?replace=${encodeURIComponent(ACTIVE)}`;
    expect((await admin.upload(url, await worldZip('new one'))).statusCode).toBe(201);
    expect(app.bedrock.status().state).toBe('running');
    expect(read(ACTIVE)).toBe('new one');

    const broken = await admin.upload(url, await worldZip('broken one', { 'db/broken': '' }));
    expect(broken.json().error).toBe('world_start_failed');
    await running();
    expect(read(ACTIVE)).toBe('new one');

    const first = (await list()).backups.at(-1)!;
    expect(first.kind).toBe('before-replace');
    expect((await admin.post(`/api/backups/${encodeURIComponent(first.id)}/restore`)).statusCode).toBe(204);
    expect(read(ACTIVE)).toBe(before);
    expect(app.bedrock.status().state).toBe('running');
  });

  it('are worked on in turn, and the server can not be stopped meanwhile', async () => {
    const [a, b, stop] = await Promise.all([
      admin.post(`${world(ACTIVE)}/backup`),
      admin.post(`${world(ACTIVE)}/backup`),
      waitFor(async () => (await list()).busy).then(() => admin.post('/api/server/stop')),
    ]);
    expect([a.statusCode, b.statusCode]).toEqual([204, 204]);
    expect(stop.json().error).toBe('world_busy');
    const { backups, busy } = await list();
    expect(new Set(backups.map((x) => x.id)).size).toBe(2);
    expect(busy).toBe(false);
  });
});

describe('backups', () => {
  it('can be downloaded and deleted', async () => {
    await admin.post(`${world(ACTIVE)}/backup`);
    const [{ id }] = (await list()).backups as [WorldsDto['backups'][number]];
    const res = await admin.get(`/api/backups/${encodeURIComponent(id)}/download`);
    expect((await unpack(res.rawPayload))('level.dat')).toBe(read(ACTIVE));
    expect((await admin.get(`/api/backups/${encodeURIComponent('../app.db')}/download`)).statusCode).toBe(404);
    expect((await admin.delete(`/api/backups/${encodeURIComponent(id)}`)).statusCode).toBe(204);
    expect((await list()).backups).toEqual([]);
  });

  it('are made by the clock when someone played, and the oldest of those go', async () => {
    const dir = path.join(config.dataDir, 'backups');
    await app.worlds.automaticBackup();
    expect((await list()).backups).toEqual([]);
    await admin.post('/api/console', { command: 'join Alex 222' });
    await waitFor(() => app.bedrock.status().players.length === 1);
    await app.worlds.automaticBackup();
    await app.worlds.automaticBackup();
    expect((await list()).backups).toMatchObject([{ kind: 'automatic' }]);

    fs.renameSync(path.join(dir, (await list()).backups[0]!.id), path.join(dir, `${ACTIVE}.2020-01-01T000000Z.automatic.mcworld`));
    fs.writeFileSync(path.join(dir, `${ACTIVE}.2019-01-01T000000Z.manual.mcworld`), '');
    await admin.put('/api/backups/settings', { everyHours: 1, keep: 1 });
    await app.worlds.automaticBackup();
    const { backups } = await list();
    expect(backups.map((b) => [b.kind, b.createdAt.slice(0, 4) > '2020'])).toEqual([['automatic', true], ['manual', false]]);
  });
});
