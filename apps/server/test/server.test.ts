import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { PERMISSIONS, type LogLine, type Permission } from '@bedrock/shared';
import { buildApp } from '../src/app';
import { client, makeApp, SETUP, waitFor, waitForState } from './helpers';

let app: FastifyInstance;
afterEach(async () => {
  await app?.close();
});

async function running(env: Record<string, string> = {}) {
  const made = await makeApp(env);
  app = made.app;
  const admin = client(app);
  await admin.register('alice');
  expect((await admin.post('/api/server/setup', SETUP)).statusCode).toBe(202);
  await waitForState(app, 'running');
  return { ...made, admin };
}

describe('set-up', () => {
  it('needs the EULA, installs, writes the settings and starts', async () => {
    const made = await makeApp();
    app = made.app;
    const admin = client(app);
    await admin.register('alice');
    expect((await admin.get('/api/server')).json()).toMatchObject({ state: 'not_installed', version: null, eulaAccepted: false });
    expect((await admin.post('/api/server/start')).json().error).toBe('not_installed');
    expect((await admin.post('/api/server/setup', { ...SETUP, acceptEula: false })).json().error).toBe('eula_required');
    expect((await admin.post('/api/server/setup', { ...SETUP, serverName: 'a;b' })).json().error).toBe('server_name_format');
    await admin.post('/api/server/setup', SETUP);
    expect((await admin.post('/api/server/setup', SETUP)).json().error).toBe('busy');
    const status = await waitForState(app, 'running');
    expect(status).toMatchObject({ version: '1.0.0.1', serverName: 'Test server', allowList: false, port: 19132, maxPlayers: 10, eulaAccepted: true });
    expect((await admin.post('/api/server/setup', SETUP)).json().error).toBe('already_installed');
    const text = fs.readFileSync(path.join(made.config.serverDir, 'server.properties'), 'utf8');
    expect(text).toContain('server-name=Test server\n# Used as the server name');
    expect(fs.existsSync(path.join(made.config.dataDir, '.install'))).toBe(false);
  });

  it('reports a failed download and can be tried again', async () => {
    const made = await makeApp();
    app = made.app;
    const admin = client(app);
    await admin.register('alice');
    fs.renameSync(made.archive, `${made.archive}.away`);
    await admin.post('/api/server/setup', SETUP);
    expect((await waitForState(app, 'not_installed')).error?.code).toBe('download_failed');
    fs.writeFileSync(made.archive, 'not a zip');
    await admin.post('/api/server/setup', SETUP);
    expect((await waitForState(app, 'not_installed')).error?.code).toBe('archive_invalid');
    fs.renameSync(`${made.archive}.away`, made.archive);
    await admin.post('/api/server/setup', SETUP);
    expect((await waitForState(app, 'running')).error).toBeNull();
  });
});

describe('running', () => {
  it('stops, starts and restarts', async () => {
    const { admin } = await running();
    expect((await admin.post('/api/server/start')).json().error).toBe('already_running');
    expect((await admin.post('/api/server/stop')).json().state).toBe('stopping');
    expect(await waitForState(app, 'stopped')).toMatchObject({ error: null, startedAt: null, restartAt: null });
    expect((await admin.post('/api/server/stop')).json().error).toBe('not_running');
    await admin.post('/api/server/start');
    const first = (await waitForState(app, 'running')).startedAt;
    await admin.post('/api/server/restart');
    await waitFor(() => app.bedrock.status(), (s) => s.state === 'running' && s.startedAt !== first);
  });

  it('saves its identity once, so that players keep trusting it', async () => {
    const { admin } = await running();
    const saves = () => app.bedrock.logLines().filter((l) => l.text === 'serveridentity save').length;
    await waitFor(() => app.bedrock.logLines().some((l) => l.text.startsWith('Saved server identity key')));
    const { startedAt } = app.bedrock.status();
    await admin.post('/api/server/restart');
    await waitFor(() => app.bedrock.status(), (s) => s.state === 'running' && s.startedAt !== startedAt);
    expect(saves()).toBe(1);
  });

  it('knows who is online', async () => {
    const { admin } = await running();
    await admin.post('/api/console', { command: 'join Big Steve 111' });
    await admin.post('/api/console', { command: 'join Alex 222' });
    const { players } = await waitFor(() => app.bedrock.status(), (s) => s.players.length === 2);
    expect(players[0]).toMatchObject({ name: 'Big Steve', xuid: '111' });
    await admin.post('/api/console', { command: 'leave Big Steve 111' });
    await waitFor(() => app.bedrock.status(), (s) => s.players.length === 1);
    // Nobody is online on a stopped server.
    await admin.post('/api/server/stop');
    expect((await waitForState(app, 'stopped')).players).toEqual([]);
  });

  it('tells its game rules, without filling the log', async () => {
    const { admin } = await running();
    await admin.post('/api/console', { command: 'gamerule PvP false' });
    const [a, b] = await Promise.all([admin.get('/api/console/quick'), admin.get('/api/console/quick')]);
    expect(a.json()).toMatchObject({ cheats: false, rules: { pvp: 'false', spawnradius: '10', playerwaypoints: 'everyone' } });
    expect(b.json()).toEqual(a.json());
    expect(app.bedrock.logLines().some((l) => l.text.includes('spawnradius'))).toBe(false);
    // Cheats can be switched on while it runs.
    await admin.patch('/api/settings', { changes: { 'allow-cheats': 'true' } });
    await admin.post('/api/console', { command: 'time set day' });
    await waitFor(() => app.bedrock.logLines().some((l) => l.text.startsWith('Set the time')));
    expect((await admin.get('/api/console/quick')).json().cheats).toBe(true);
    await admin.post('/api/server/stop');
    await waitForState(app, 'stopped');
    expect((await admin.get('/api/console/quick')).json().error).toBe('not_running');
  });

  it('is ended when it does not stop by itself', async () => {
    const { admin } = await running({ STOP_TIMEOUT_MS: '200' });
    await admin.post('/api/console', { command: 'hang' });
    await admin.post('/api/server/stop');
    await waitForState(app, 'stopped');
    expect(app.bedrock.logLines().some((l) => l.text.includes('did not stop in time'))).toBe(true);
  });

  it('starts again after a crash, but not forever', async () => {
    const { admin, config } = await running({ RESTART_DELAY_MS: '5' });
    const { startedAt } = app.bedrock.status();
    await admin.post('/api/console', { command: 'crash' });
    await waitFor(() => app.bedrock.status(), (s) => s.state === 'running' && s.startedAt !== startedAt);
    fs.writeFileSync(path.join(config.serverDir, 'fail-start'), '');
    await admin.post('/api/console', { command: 'crash' });
    const status = await waitFor(() => app.bedrock.status(), (s) => s.state === 'crashed' && s.restartAt === null);
    expect(status.error?.code).toBe('start_failed');
    // Starting by hand works again.
    fs.rmSync(path.join(config.serverDir, 'fail-start'));
    await admin.post('/api/server/start');
    await waitForState(app, 'running');
  });

  it('can be stopped while it waits to start again', async () => {
    const { admin } = await running({ RESTART_DELAY_MS: '300' });
    await admin.post('/api/console', { command: 'crash' });
    expect((await waitForState(app, 'crashed')).restartAt).not.toBeNull();
    await admin.post('/api/server/stop');
    expect(app.bedrock.status()).toMatchObject({ state: 'stopped', restartAt: null });
    await new Promise((r) => setTimeout(r, 500));
    expect(app.bedrock.status().state).toBe('stopped');
  });

  it('runs again with the app, unless someone stopped it', async () => {
    const { config, db } = await running();
    await app.close();
    expect(app.bedrock.status().state).toBe('stopped');
    app = await buildApp(config, db);
    app.bedrock.resume();
    await waitForState(app, 'running');
    void app.bedrock.stop();
    await waitForState(app, 'stopped');
    await app.close();
    app = await buildApp(config, db);
    app.bedrock.resume();
    expect(app.bedrock.status().state).toBe('stopped');
  });
});

describe('console', () => {
  it('shows output and who typed what, and takes single lines only', async () => {
    const { admin } = await running();
    expect((await admin.post('/api/console', { command: 'say a\nstop' })).json().error).toBe('single_line');
    expect((await admin.post('/api/console', { command: '/say hello' })).statusCode).toBe(204);
    const lines = await waitFor(async () => (await admin.get('/api/console')).json() as LogLine[], (l) => l.some((x) => x.text === '[Server] hello'));
    expect(lines.find((l) => l.kind === 'command')).toMatchObject({ text: 'say hello', user: 'alice' });
    await admin.post('/api/console', { command: 'nonsense' });
    await waitFor(() => app.bedrock.logLines(), (l) => l.some((x) => x.level === 'error' && x.text.startsWith('Unknown command')));
    // "stop" is not a crash.
    await admin.post('/api/console', { command: '/stop' });
    expect((await waitForState(app, 'stopped')).error).toBeNull();
    expect((await admin.post('/api/console', { command: 'list' })).json().error).toBe('not_running');
  });
});

describe('permissions', () => {
  /** What each request needs; everything else must be refused. */
  const guarded: [string, string, unknown, Permission[]][] = [
    ['POST', '/api/server/setup', SETUP, ['settings', 'updates']],
    ['POST', '/api/server/start', undefined, ['power']],
    ['POST', '/api/server/stop', undefined, ['power']],
    ['POST', '/api/server/restart', undefined, ['power']],
    ['GET', '/api/console', undefined, ['console']],
    ['POST', '/api/console', { command: 'list' }, ['console']],
    ['GET', '/api/settings', undefined, ['settings']],
    ['PATCH', '/api/settings', { changes: {} }, ['settings']],
    ['PUT', '/api/settings/file', { base: '', text: '' }, ['settings']],
    ['GET', '/api/players', undefined, ['players']],
    ['POST', '/api/players/allowlist', { name: 'Alex' }, ['players']],
    ['POST', '/api/players/allowlist/remove', { name: 'Alex' }, ['players']],
    ['PUT', '/api/players/1/level', { level: 'member' }, ['players']],
    ['POST', '/api/players/1/kick', undefined, ['players']],
    ['GET', '/api/worlds', undefined, ['worlds']],
    ['POST', '/api/worlds', {}, ['worlds']],
    ['POST', '/api/worlds/upload', {}, ['worlds']],
    ['GET', '/api/worlds/x/download', undefined, ['worlds']],
    ['GET', '/api/worlds/x/options', undefined, ['worlds']],
    ['PATCH', '/api/worlds/x/options', {}, ['worlds']],
    ['POST', '/api/worlds/x/activate', undefined, ['worlds']],
    ['POST', '/api/worlds/x/rename', { name: 'y' }, ['worlds']],
    ['POST', '/api/worlds/x/duplicate', { name: 'y' }, ['worlds']],
    ['POST', '/api/worlds/x/backup', undefined, ['worlds']],
    ['DELETE', '/api/worlds/x', undefined, ['worlds']],
    ['GET', '/api/worlds/x/pictures', undefined, ['worlds']],
    ['PUT', '/api/worlds/x/pictures', { on: true }, ['worlds']],
    ['POST', '/api/worlds/x/pictures/upload?name=y', {}, ['worlds']],
    ['PATCH', '/api/worlds/x/pictures/1', { name: 'y' }, ['worlds']],
    ['DELETE', '/api/worlds/x/pictures/1', undefined, ['worlds']],
    ['GET', '/api/worlds/x/pictures/1/image', undefined, ['worlds']],
    ['GET', '/api/worlds/x/plans', undefined, ['worlds']],
    ['PUT', '/api/worlds/x/plans', { on: true }, ['worlds']],
    ['POST', '/api/worlds/x/plans/upload?name=y', {}, ['worlds']],
    ['GET', '/api/worlds/x/plans/1/contents', undefined, ['worlds']],
    ['PATCH', '/api/worlds/x/plans/1', { name: 'y' }, ['worlds']],
    ['DELETE', '/api/worlds/x/plans/1', undefined, ['worlds']],
    ['PUT', '/api/backups/settings', { everyHours: 0, keep: 1 }, ['worlds']],
    ['GET', '/api/backups/x/download', undefined, ['worlds']],
    ['POST', '/api/backups/x/restore', undefined, ['worlds']],
    ['DELETE', '/api/backups/x', undefined, ['worlds']],
    ['GET', '/api/addons', undefined, ['worlds']],
    ['POST', '/api/addons/upload', {}, ['worlds']],
    ['PUT', '/api/addons/worlds/x', { behavior: [], resource: [] }, ['worlds']],
    ['PUT', '/api/addons/scripts', {}, ['worlds']],
    ['GET', '/api/addons/packs/x/icon', undefined, ['worlds']],
    ['PUT', '/api/addons/packs/x/link', { link: null }, ['worlds']],
    ['DELETE', '/api/addons/packs/x', undefined, ['worlds']],
    ['GET', '/api/updates', undefined, ['updates']],
    ['POST', '/api/updates/check', undefined, ['updates']],
    ['POST', '/api/updates/install', { version: 'x' }, ['updates']],
    ['PUT', '/api/updates/settings', { auto: false, hour: 4 }, ['updates']],
    ['GET', '/api/console/quick', undefined, ['console']],
    ['GET', '/api/server/schedule', undefined, ['power']],
    ['PUT', '/api/server/schedule', {}, ['power']],
    ['POST', '/api/console', { command: 'stop' }, ['console', 'power']],
  ];

  it('are checked on every route', async () => {
    ({ app } = await makeApp());
    const [admin, bob] = [client(app), client(app)];
    await admin.register('alice');
    const id = (await bob.register('bob')).json().id;
    const send = async (method: string, url: string, body: unknown) => (await bob.request(method as 'GET', url, body)).statusCode;
    for (const [method, url, body, needs] of guarded) {
      for (const missing of needs) {
        await admin.patch(`/api/admin/users/${id}`, { permissions: PERMISSIONS.filter((p) => p !== missing) });
        expect(await send(method, url, body), `${url} without ${missing}`).toBe(403);
      }
      await admin.patch(`/api/admin/users/${id}`, { permissions: needs });
      expect(await send(method, url, body), url).not.toBe(403);
      // Whatever it started.
      if (url.endsWith('setup')) await waitForState(app, 'running');
    }
    await admin.patch(`/api/admin/users/${id}`, { permissions: [] });
    expect((await bob.get('/api/server')).statusCode).toBe(200);
    expect((await bob.get('/api/server/connection')).statusCode).toBe(200);
    for (const url of ['/api/server', '/api/server/connection', '/api/console', '/api/events']) expect((await client(app).get(url)).statusCode).toBe(401);
  });

  it('decide who gets console lines live, also after they change', async () => {
    const { admin } = await running();
    const bob = client(app);
    const id = (await bob.register('bob')).json().id;
    const base = await app.listen({ port: 0, host: '127.0.0.1' });
    const listen = async (cookie: string) => {
      const res = await fetch(`${base}/api/events`, { headers: { cookie } });
      const stream = { text: '', ended: false };
      void (async () => {
        const decoder = new TextDecoder();
        for await (const chunk of res.body!) stream.text += decoder.decode(chunk as Uint8Array);
        stream.ended = true;
      })().catch(() => (stream.ended = true));
      return stream;
    };
    const [a, b] = [await listen(admin.cookie()!), await listen(bob.cookie()!)];
    await admin.post('/api/console', { command: 'say secret' });
    await admin.post('/api/console', { command: 'join Alex 1' });
    await waitFor(() => a.text.includes('secret') && b.text.includes('Alex'));
    expect(b.text).not.toContain('secret');
    await admin.patch(`/api/admin/users/${id}`, { permissions: ['console'] });
    await waitFor(() => b.ended);
    const again = await listen(bob.cookie()!);
    await admin.post('/api/console', { command: 'say open' });
    await waitFor(() => again.text.includes('open'));
  });
});
