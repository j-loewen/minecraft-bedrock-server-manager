import fs from 'node:fs';
import path from 'node:path';
import yazl from 'yazl';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { AddonsDto, UpdatesDto, WorldsDto } from '@bedrock/shared';
import { writeFakeArchive } from '../dev/fake-archive.mjs';
import type { AppConfig } from '../src/config';
import { parseLooseJson } from '../src/lib/json';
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

const WORLD = 'Bedrock level';
const file = (rel: string) => path.join(config.serverDir, rel);
const read = (rel: string) => fs.readFileSync(file(rel), 'utf8');

async function zip(files: Record<string, string | Buffer>): Promise<Buffer> {
  const out = new yazl.ZipFile();
  for (const [name, content] of Object.entries(files)) out.addBuffer(Buffer.from(content), name);
  out.end();
  const chunks: Buffer[] = [];
  for await (const chunk of out.outputStream) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

describe('add-ons', () => {
  const BP = '11111111-1111-4111-8111-111111111111';
  const RP = '22222222-2222-4222-8222-222222222222';
  const manifest = (uuid: string, type: string, version: unknown = [1, 0, 0], more = {}) =>
    JSON.stringify({ format_version: 2, header: { name: `§l${type} pack`, description: 'pack.about', uuid, version }, modules: [{ type, uuid, version }], ...more });
  const addon = async (version: unknown = [1, 0, 0]) =>
    zip({
      'My BP/manifest.json': `\uFEFF// made by hand\n${manifest(BP, 'data', version, { dependencies: [{ uuid: RP, version }, { module_name: '@minecraft/server', version: '2.0.0-beta' }] })}`,
      'My BP/pack_icon.png': 'png',
      'My BP/texts/en_US.lang': 'pack.about=Adds things\t#\n',
      'res.mcpack': await zip({ 'manifest.json': manifest(RP, 'resources', version) }),
    });
  const on = `/api/addons/upload?world=${encodeURIComponent(WORLD)}`;
  const get = async () => (await admin.get('/api/addons')).json<AddonsDto>();
  const entries = (type: string) => JSON.parse(read(`worlds/${WORLD}/world_${type}_packs.json`)) as unknown;

  it('are installed with all their packs, and switched on', async () => {
    expect((await get()).packs).toEqual([]);
    expect((await admin.upload(on, await addon())).json()).toEqual({ names: ['data pack', 'resources pack'] });
    const { packs, worlds } = await get();
    expect(packs).toMatchObject([
      { id: BP, type: 'behavior', name: 'data pack', description: 'Adds things', version: '1.0.0', needs: [RP], modules: ['@minecraft/server'], beta: true, hasIcon: true, world: null },
      { id: RP, type: 'resource', hasIcon: false },
    ]);
    expect(worlds).toEqual([{ world: WORLD, active: true, behavior: [BP], resource: [RP], betaApis: false }]);
    expect(entries('behavior')).toEqual([{ pack_id: BP, version: [1, 0, 0] }]);
    expect(app.bedrock.status()).toMatchObject({ state: 'running', restartNeeded: true });
    expect((await admin.get(`/api/addons/packs/${BP}/icon`)).headers['content-type']).toBe('image/png');
    expect((await admin.get(`/api/addons/packs/${RP}/icon`)).statusCode).toBe(404);
  });

  it('are updated, switched off and removed', async () => {
    await admin.upload(on, await addon());
    // The world must name the new version; the server is restarted for the change of files.
    await admin.upload('/api/addons/upload', await addon('1.2.0'));
    expect((await get()).packs.map((p) => p.version)).toEqual(['1.2.0', '1.2.0']);
    expect(entries('resource')).toEqual([{ pack_id: RP, version: '1.2.0' }]);
    expect(app.bedrock.status()).toMatchObject({ state: 'running', restartNeeded: false });

    const url = `/api/addons/worlds/${encodeURIComponent(WORLD)}`;
    expect((await admin.put(url, { behavior: [], resource: [RP] })).json<AddonsDto>().worlds[0]).toMatchObject({ behavior: [], resource: [RP] });
    expect((await admin.put(url, { behavior: [RP], resource: [] })).json().error).toBe('pack_not_found');
    expect((await admin.put(url, { behavior: [BP, BP], resource: [] })).statusCode).toBe(400);
    expect((await admin.put('/api/addons/worlds/nope', { behavior: [], resource: [] })).json().error).toBe('world_not_found');

    expect((await admin.delete(`/api/addons/packs/${RP}`)).statusCode).toBe(200);
    expect((await get()).packs.map((p) => p.id)).toEqual([BP]);
    expect(entries('resource')).toEqual([]);
    expect(app.bedrock.status().state).toBe('running');
    // Mojang's own packs are neither shown nor touched.
    expect(fs.existsSync(file('behavior_packs/vanilla'))).toBe(true);
  });

  it('remember the web page they come from', async () => {
    await admin.upload(on, await addon());
    const link = (id: string, value: unknown) => admin.put(`/api/addons/packs/${id}/link`, { link: value });
    const links = async () => (await get()).packs.map((p) => p.link);
    const page = 'https://www.curseforge.com/minecraft-bedrock/addons/example';
    expect(await links()).toEqual([null, null]);
    expect((await link(BP, ` ${page} `)).json<AddonsDto>().packs[0]).toMatchObject({ id: BP, link: page });
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'curseforge.com/x', 'https://user:secret@example.com', '', 5]) {
      expect((await link(BP, bad)).statusCode, String(bad)).toBe(400);
    }
    expect((await link('nope', page)).json().error).toBe('pack_not_found');
    // An update keeps it, deleting the pack does not.
    await admin.upload('/api/addons/upload', await addon('1.2.0'));
    expect(await links()).toEqual([page, null]);
    await link(RP, page);
    await link(RP, null);
    expect(await links()).toEqual([page, null]);
    await admin.delete(`/api/addons/packs/${BP}`);
    await admin.upload(on, await addon());
    expect(await links()).toEqual([null, null]);
  });

  it('are not taken from other files', async () => {
    const send = async (body: Buffer) => (await admin.upload(on, body)).json().error;
    expect(await send(Buffer.from('nothing'))).toBe('addon_invalid');
    expect(await send(await zip({ 'readme.txt': 'x' }))).toBe('addon_invalid');
    expect(await send(await zip({ 'manifest.json': '{' }))).toBe('addon_invalid');
    expect(await send(await zip({ 'manifest.json': manifest('../../evil', 'data') }))).toBe('addon_invalid');
    expect(await send(await zip({ 'manifest.json': manifest(BP, 'skin_pack') }))).toBe('addon_unsupported');
    expect((await get()).packs).toEqual([]);
  });

  it('get script modules and variables', async () => {
    const save = (allowedModules: string[], variables: string) => admin.put('/api/addons/scripts', { allowedModules, variables });
    expect((await get()).allowedModules).toEqual(['@minecraft/server']);
    expect((await save(['@minecraft/server-net'], '{"a":1}')).json()).toMatchObject({ allowedModules: ['@minecraft/server-net'] });
    expect(JSON.parse(read('config/default/variables.json'))).toEqual({ a: 1 });
    expect((await save([], '[1]')).json().error).toBe('variables_format');
    expect((await save(['../x'], '{}')).statusCode).toBe(400);
  });

  it('may have comments in their manifest', () => {
    expect(parseLooseJson('\uFEFF{ // a\n "u": "http://x/*y*/", /* b */ "l": [1, 2,], "s": "a,]\\"//", }')).toEqual({ u: 'http://x/*y*/', l: [1, 2], s: 'a,]"//' });
  });
});

describe('updates', () => {
  const status = async () => (await admin.get('/api/updates')).json<UpdatesDto>();
  const done = () => waitFor(status, (s) => s.task === null);
  async function release(version: string, extra: Record<string, string> = {}) {
    config.bdsDownloadUrl = path.join(config.dataDir, `bedrock-server-${version}.zip`);
    await writeFakeArchive(config.bdsDownloadUrl, extra);
  }
  const backups = async () => (await admin.get('/api/worlds')).json<WorldsDto>().backups.map((b) => b.kind);

  it('are found and installed, after a backup', async () => {
    expect((await admin.post('/api/updates/check')).json()).toMatchObject({ installed: '1.0.0.1', latest: '1.0.0.1', available: false });
    await release('1.0.0.10', { bedrock_server: 'v10' });
    expect((await admin.post('/api/updates/check')).json()).toMatchObject({ latest: '1.0.0.10', available: true });
    expect((await admin.post('/api/updates/install')).statusCode).toBe(202);
    expect((await admin.post('/api/updates/install')).json().error).toBe('busy');
    expect(await done()).toMatchObject({ installed: '1.0.0.10', available: false, error: null });
    expect(app.bedrock.status()).toMatchObject({ state: 'running', version: '1.0.0.10', serverName: 'Test server' });
    expect(read('bedrock_server')).toBe('v10');
    expect(await backups()).toEqual(['before-update']);
  });

  it('are undone when the new server does not start', async () => {
    const level = read(`worlds/${WORLD}/level.dat`);
    await release('1.0.0.2', { bedrock_server: 'v2', 'fail-start': '', 'behavior_packs/vanilla_2/manifest.json': '{}' });
    await admin.post('/api/updates/install');
    expect(await done()).toMatchObject({ installed: '1.0.0.1', error: { code: 'update_start_failed' } });
    await waitForState(app, 'running');
    expect(read('bedrock_server')).toBe('not a real program');
    expect(fs.existsSync(file('fail-start'))).toBe(false);
    expect(fs.readdirSync(file('behavior_packs'))).toEqual(['vanilla']);
    expect(read(`worlds/${WORLD}/level.dat`)).toBe(level);
    fs.rmSync(config.bdsDownloadUrl!);
    await admin.post('/api/updates/install');
    expect(await done()).toMatchObject({ installed: '1.0.0.1', error: { code: 'download_failed' } });
    expect(app.bedrock.status().state).toBe('running');
    expect((await admin.post('/api/updates/install', { version: '../1' })).json().error).toBe('version_format');
  });

  it('come by themselves at the hour chosen, when nobody is playing', async () => {
    await release('1.0.0.3');
    const at = (hour: number) => new Date(new Date().setHours(hour, 10));
    await app.updates.tick(at(4));
    expect((await status()).installed).toBe('1.0.0.1');
    await admin.put('/api/updates/settings', { auto: true, hour: 5 });
    await app.updates.tick(at(4));
    await admin.post('/api/console', { command: 'join Alex 222' });
    await waitFor(() => app.bedrock.status().players.length === 1);
    await app.updates.tick(at(5));
    expect((await status()).installed).toBe('1.0.0.1');
    await admin.post('/api/console', { command: 'leave Alex 222' });
    await waitFor(() => app.bedrock.status().players.length === 0);
    await app.updates.tick(at(5));
    expect((await status()).installed).toBe('1.0.0.3');
  });
});
