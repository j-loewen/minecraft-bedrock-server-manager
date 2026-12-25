import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { KNOWN_SETTINGS, settingValueOk, type PlayersDto, type SettingsDto } from '@bedrock/shared';
import { describeProperties, parseProperties, updateProperties } from '../src/bedrock/properties';
import { client, makeApp, SETUP, waitFor, waitForState } from './helpers';

let app: FastifyInstance;
afterEach(async () => {
  await app?.close();
});

async function running() {
  const made = await makeApp();
  app = made.app;
  const admin = client(app);
  await admin.register('alice');
  await admin.post('/api/server/setup', SETUP);
  await waitForState(app, 'running');
  const file = (name: string) => path.join(made.config.serverDir, name);
  return { ...made, admin, file, json: (name: string) => JSON.parse(fs.readFileSync(file(name), 'utf8')) as unknown };
}
const logged = (text: string) => waitFor(() => app.bedrock.logLines().some((l) => l.text === text));

const shippedText = fs.readFileSync(path.join(import.meta.dirname, '../dev/server.properties'), 'utf8');

describe('the settings we know', () => {
  const shipped = describeProperties(shippedText);

  it('are the ones Mojang ships, with defaults we would accept', () => {
    expect(shipped.map((s) => s.key).filter((k) => !KNOWN_SETTINGS.has(k))).toEqual([]);
    expect([...KNOWN_SETTINGS.keys()].filter((k) => !shipped.some((s) => s.key === k))).toEqual([]);
    expect(shipped.filter((s) => !settingValueOk(s.key, s.default)).map((s) => `${s.key}=${s.default}`)).toEqual([]);
    expect(new Set(shipped.map((s) => s.key)).size).toBe(shipped.length);
  });

  it('have their explanations, and examples are not taken for settings', () => {
    const udp = shipped.find((s) => s.key === 'server-udp-ports')!;
    expect(udp.default).toBe('');
    expect(udp.description).toContain('Single UDP port shared by all clients');
    expect(shipped.find((s) => s.key === 'force-gamemode')).toMatchObject({ default: 'false', description: expect.stringContaining('force-gamemode=true forces') as string });
  });

  it('go back to the default, and can be set again on the same line', () => {
    const off = updateProperties(shippedText, { gamemode: null });
    expect(parseProperties(off).has('gamemode')).toBe(false);
    expect(updateProperties(off, { gamemode: 'survival' })).toBe(shippedText.replace(/\r\n/g, '\n'));
  });

  it('refuse values that would break the server or leave its folder', () => {
    for (const [key, bad] of [
      ['level-name', '../../etc'], ['level-name', '..'], ['level-name', ''], ['server-name', 'a;b'], ['max-players', '0'], ['max-players', 'ten'], ['tick-distance', '13'],
      ['gamemode', 'spectator'], ['online-mode', 'yes'], ['server-build-radius-ratio', '1.5'], ['level-seed', 'a\nonline-mode=false'], ['something-new', 'a\u0000'],
    ] as const) expect(settingValueOk(key, bad), `${key}=${bad}`).toBe(false);
    for (const [key, good] of [['server-build-radius-ratio', '0.5'], ['persistent-ticking-area-max-count', 'unlimited'], ['level-seed', ''], ['something-new', 'x'], ['level-name', 'My world. 2']] as const) {
      expect(settingValueOk(key, good), `${key}=${good}`).toBe(true);
    }
  });
});

describe('settings', () => {
  it('are saved; some at once, the others with a restart', async () => {
    const { admin, file } = await running();
    const before = (await admin.get('/api/settings')).json() as SettingsDto;
    expect(before.settings.find((s) => s.key === 'max-players')).toMatchObject({ value: '10', default: '10', isSet: true, group: 'general' });

    await admin.patch('/api/settings', { changes: { difficulty: 'hard', 'allow-cheats': 'true', 'allow-list': 'true' } });
    for (const command of ['changesetting difficulty hard', 'changesetting allow-cheats true', 'allowlist on']) await logged(command);
    expect(app.bedrock.status()).toMatchObject({ restartNeeded: false, allowList: true });

    const after = (await admin.patch('/api/settings', { changes: { 'max-players': '20', 'script-watchdog-enable': 'true' } })).json() as SettingsDto;
    expect(after.settings.find((s) => s.key === 'max-players')?.value).toBe('20');
    expect(fs.readFileSync(file('server.properties'), 'utf8')).toContain('max-players=20\n# The maximum number');
    expect(app.bedrock.status().restartNeeded).toBe(true);
    // Back to what the running server has; a default written down is no change either.
    await admin.patch('/api/settings', { changes: { 'max-players': null } });
    expect(app.bedrock.status().restartNeeded).toBe(false);
    await admin.patch('/api/settings', { changes: { 'max-players': '30' } });
    const { startedAt } = app.bedrock.status();
    await admin.post('/api/server/restart');
    await waitFor(() => app.bedrock.status(), (s) => s.state === 'running' && s.startedAt !== startedAt);
    expect(app.bedrock.status()).toMatchObject({ restartNeeded: false, maxPlayers: 30 });
  });

  it('are refused as a whole when one is wrong', async () => {
    const { admin, file } = await running();
    const before = fs.readFileSync(file('server.properties'), 'utf8');
    expect((await admin.patch('/api/settings', { changes: { gamemode: 'creative', 'level-name': '../x' } })).json()).toMatchObject({ error: 'setting_invalid', params: { key: 'level-name' } });
    expect((await admin.patch('/api/settings', { changes: { 'a b\nc': 'x' } })).statusCode).toBe(400);
    expect(fs.readFileSync(file('server.properties'), 'utf8')).toBe(before);
  });

  it('can be edited as a file, but not over a newer one', async () => {
    const { admin } = await running();
    const { text } = (await admin.get('/api/settings')).json() as SettingsDto;
    expect((await admin.put('/api/settings/file', { base: text, text: `${text}\nlevel-name=../x` })).json().error).toBe('setting_invalid');
    const saved = await admin.put('/api/settings/file', { base: text, text: `${text}\nmy-key=1\n` });
    expect((saved.json() as SettingsDto).settings.at(-1)).toMatchObject({ key: 'my-key', value: '1', default: null, group: 'other' });
    expect((await admin.put('/api/settings/file', { base: text, text })).json().error).toBe('settings_changed');
  });
});

describe('players', () => {
  const players = async (admin: ReturnType<typeof client>) => ((await admin.get('/api/players')).json() as PlayersDto).players;

  it('are remembered after they leave, also when the server stops', async () => {
    const { admin } = await running();
    await admin.post('/api/console', { command: 'join Big Steve 111' });
    const [steve] = await waitFor(() => players(admin), (p) => p.length === 1);
    expect(steve).toMatchObject({ name: 'Big Steve', xuid: '111', online: true, allowlisted: false, level: null });
    await admin.post('/api/server/stop');
    await waitForState(app, 'stopped');
    expect(await players(admin)).toMatchObject([{ name: 'Big Steve', online: false }]);
  });

  it('are put on the allowlist and taken off, keeping what the file has', async () => {
    const { admin, file, json } = await running();
    fs.writeFileSync(file('allowlist.json'), JSON.stringify([{ name: 'Old', ignoresPlayerLimit: true, note: 'mine' }]));
    await admin.post('/api/console', { command: 'join Big Steve 111' });
    await waitFor(() => players(admin), (p) => p.length === 2);
    await admin.post('/api/players/allowlist', { name: 'big steve' });
    await admin.post('/api/players/allowlist', { name: 'Alex' });
    await logged('allowlist reload');
    expect(json('allowlist.json')).toEqual([
      { name: 'Old', ignoresPlayerLimit: true, note: 'mine' },
      { ignoresPlayerLimit: false, name: 'big steve', xuid: '111' },
      { ignoresPlayerLimit: false, name: 'Alex' },
    ]);
    expect((await admin.post('/api/players/allowlist', { name: 'ALEX' })).json().error).toBe('already_allowlisted');
    expect((await admin.post('/api/players/allowlist', { name: 'a" b' })).json().error).toBe('gamertag_format');
    // One line per person, whichever file they are in.
    expect(await players(admin)).toHaveLength(3);
    await admin.post('/api/players/allowlist/remove', { name: 'Alex' });
    await admin.post('/api/players/allowlist/remove', { name: 'New name', xuid: '111' });
    expect((await admin.post('/api/players/allowlist/remove', {})).statusCode).toBe(400);
    expect(json('allowlist.json')).toEqual([{ name: 'Old', ignoresPlayerLimit: true, note: 'mine' }]);
  });

  it('get permission levels', async () => {
    const { admin, json } = await running();
    await admin.put('/api/players/111/level', { level: 'operator' });
    await admin.put('/api/players/222/level', { level: 'visitor' });
    await logged('permission reload');
    expect(json('permissions.json')).toEqual([{ permission: 'operator', xuid: '111' }, { permission: 'visitor', xuid: '222' }]);
    await admin.put('/api/players/111/level', { level: null });
    expect(json('permissions.json')).toEqual([{ permission: 'visitor', xuid: '222' }]);
    expect((await admin.put('/api/players/abc/level', { level: 'member' })).statusCode).toBe(400);
  });

  it('are kicked', async () => {
    const { admin } = await running();
    expect((await admin.post('/api/players/111/kick')).json().error).toBe('player_offline');
    await admin.post('/api/console', { command: 'join Big Steve 111' });
    await waitFor(() => app.bedrock.status().players.length === 1);
    expect((await admin.post('/api/players/111/kick', { reason: 'x" stop' })).json().error).toBe('kick_reason_format');
    expect((await admin.post('/api/players/111/kick', { reason: 'Bed time' })).statusCode).toBe(204);
    await waitFor(() => app.bedrock.status().players.length === 0);
    expect(app.bedrock.logLines().find((l) => l.kind === 'command' && l.text.startsWith('kick'))).toMatchObject({ text: 'kick 111 "Bed time"', user: 'alice' });
  });

  it('files that are damaged are reported, not overwritten', async () => {
    const { admin, file } = await running();
    fs.writeFileSync(file('allowlist.json'), '[{"name": "Steve",]');
    expect((await admin.post('/api/players/allowlist', { name: 'Alex' })).json()).toMatchObject({ error: 'file_damaged', params: { file: 'allowlist.json' } });
    expect(fs.readFileSync(file('allowlist.json'), 'utf8')).toBe('[{"name": "Steve",]');
  });
});
