import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { writeFakeArchive } from '../dev/fake-archive.mjs';
import { install, installedVersion } from '../src/bedrock/installer';
import { logEvent, parseLine, parseRules } from '../src/bedrock/log-parser';
import { connectionReport, parseProcNet } from '../src/bedrock/network-check';
import { parseProperties, updateProperties } from '../src/bedrock/properties';
import { loadConfig } from '../src/config';
import { extractZip } from '../src/lib/zip';

const shipped = fs.readFileSync(path.join(import.meta.dirname, '../dev/server.properties'), 'utf8');
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'bedrock-test-'));

describe('server.properties', () => {
  it('reads the file Mojang ships, without what is commented out', () => {
    const props = parseProperties(shipped);
    expect(props.get('server-name')).toBe('Dedicated Server');
    expect(props.get('level-seed')).toBe('');
    expect(props.has('server-udp-ports')).toBe(false);
    expect(props.has('script-watchdog-enable')).toBe(false);
  });

  it('changes only the lines concerned', () => {
    const changed = updateProperties(shipped, { gamemode: 'creative', 'server-udp-ports': '19140-19155', 'script-watchdog-enable': 'false', 'new-key': 'a=b' });
    const [before, after] = [shipped.split(/\r?\n/), changed.split('\n')];
    expect(after.length).toBe(before.length + 1);
    expect(after.filter((line, i) => line !== before[i])).toEqual(['gamemode=creative', 'server-udp-ports=19140-19155', 'script-watchdog-enable=false', 'new-key=a=b', '']);
    expect(parseProperties(changed).get('new-key')).toBe('a=b');
    expect(updateProperties(shipped, {})).toBe(shipped.replace(/\r\n/g, '\n'));
  });

  it('refuses values that would add a line', () => {
    expect(() => updateProperties(shipped, { 'server-name': 'x\nonline-mode=false' })).toThrow();
  });
});

describe('log', () => {
  it('reads level, text and events', () => {
    expect(parseLine('[2026-12-25 10:00:00:123 WARN] Careful')).toEqual({ level: 'warn', text: 'Careful' });
    expect(parseLine('Quit correctly')).toEqual({ level: 'info', text: 'Quit correctly' });
    expect(logEvent('Server started.')).toEqual({ type: 'started' });
    expect(logEvent('Player connected: Big Steve, xuid: 2535')).toEqual({ type: 'connected', name: 'Big Steve', xuid: '2535' });
    expect(logEvent('Player disconnected: Big Steve, xuid: 2535, pfid: ab')).toEqual({ type: 'disconnected', name: 'Big Steve', xuid: '2535' });
    expect(logEvent('[Server] Player connected: Fake, xuid: 1')).toBeNull();
  });
});

describe('game rules', () => {
  it('are read from one line or several', () => {
    expect(parseRules('pvp = true, spawnRadius = 10')).toEqual([['pvp', 'true'], ['spawnradius', '10']]);
    expect(parseRules('keepInventory=false')).toEqual([['keepinventory', 'false']]);
    for (const other of ['Server started.', 'Bedrock level/db/CURRENT:16, Bedrock level/level.dat:3', 'Game rule pvp has been updated to true']) expect(parseRules(other)).toBeNull();
  });
});

describe('installer', () => {
  it("replaces Mojang's files and keeps the users'", async () => {
    const dataDir = temp();
    const config = loadConfig({ DATA_DIR: dataDir });
    const zip = path.join(dataDir, 'a.zip');
    const run = (version: string) => install(config, { version, url: zip }, new AbortController().signal, () => undefined);
    const file = (rel: string) => path.join(config.serverDir, rel);
    await writeFakeArchive(zip, { 'behavior_packs/vanilla_1/manifest.json': '1', 'definitions/old.json': '{}' });
    await run('1.0.0.1');
    expect(installedVersion(config.serverDir)).toBe('1.0.0.1');
    fs.writeFileSync(file('server.properties'), 'server-name=Mine\n');
    fs.writeFileSync(file('allowlist.json'), '[{"name":"me"}]');
    fs.writeFileSync(file('config/default/permissions.json'), 'mine');
    fs.mkdirSync(file('worlds/W'), { recursive: true });
    fs.mkdirSync(file('behavior_packs/my_addon'), { recursive: true });
    await writeFakeArchive(zip, { bedrock_server: 'v2', 'behavior_packs/vanilla_2/manifest.json': '2', 'config/new.json': 'n', 'worlds/W/evil': 'x', 'keys/k': 'x' });
    await run('1.0.0.2');
    expect(installedVersion(config.serverDir)).toBe('1.0.0.2');
    expect(fs.readFileSync(file('bedrock_server'), 'utf8')).toBe('v2');
    expect(fs.readFileSync(file('server.properties'), 'utf8')).toBe('server-name=Mine\n');
    expect(fs.readFileSync(file('allowlist.json'), 'utf8')).toContain('me');
    expect(fs.readFileSync(file('config/default/permissions.json'), 'utf8')).toBe('mine');
    expect(fs.readdirSync(file('behavior_packs')).sort()).toEqual(['my_addon', 'vanilla', 'vanilla_2']);
    for (const [rel, there] of [['config/new.json', true], ['definitions/old.json', false], ['worlds/W/evil', false], ['keys', false]] as const) {
      expect(fs.existsSync(file(rel)), rel).toBe(there);
    }
  });
});

describe('unpacking', () => {
  it('stops at the limits, whatever the archive is', async () => {
    const dir = temp();
    const zip = path.join(dir, 'bomb.zip');
    await writeFakeArchive(zip, { big: '0'.repeat(5_000_000) });
    const to = (name: string) => {
      fs.mkdirSync(path.join(dir, name));
      return path.join(dir, name);
    };
    await expect(extractZip(zip, to('a'), { maxBytes: 1_000_000, maxEntries: 100 })).rejects.toThrow('too much data');
    await expect(extractZip(zip, to('b'), { maxBytes: 1e9, maxEntries: 3 })).rejects.toThrow('too many files');
  });

  it('never writes outside the folder', async () => {
    const dir = temp();
    const zip = path.join(dir, 'slip.zip');
    await writeFakeArchive(zip, { 'aa/evil.txt': 'x' });
    // The writer refuses such names, so they are put in afterwards (same length).
    fs.writeFileSync(zip, Buffer.from(fs.readFileSync(zip, 'latin1').replaceAll('aa/evil.txt', '../evil.txt'), 'latin1'));
    fs.mkdirSync(path.join(dir, 'out'));
    await expect(extractZip(zip, path.join(dir, 'out'), { maxBytes: 1e9, maxEntries: 100 })).rejects.toThrow();
    expect(fs.existsSync(path.join(dir, 'evil.txt'))).toBe(false);
  });
});

describe('connection check', () => {
  it('reads /proc/net', () => {
    const text = `  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 00000000:4ABC 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 12345 1 0000000000000000 100 0 0 10 0
`;
    expect(parseProcNet(text)).toEqual([{ port: 19132, state: '0A', inode: '12345' }]);
  });

  it('points out an empty allowlist and switched-off LAN visibility', () => {
    const { checks } = connectionReport({ running: false, pid: undefined, port: 19132, udpPorts: '', lanVisible: false, allowList: true, allowListCount: 0 });
    expect(checks.find((c) => c.id === 'allowlist')).toMatchObject({ status: 'error', result: 'empty' });
    expect(checks.find((c) => c.id === 'lan')).toMatchObject({ status: 'warn', result: 'off' });
  });
});
