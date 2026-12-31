import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import type { FastifyBaseLogger } from 'fastify';
import { LOG_LIMIT, type ConnectionReport, type ErrorCode, type LogLine, type OnlinePlayer, type ServerState, type ServerStatus, type SetupInput } from '@bedrock/shared';
import type { AppConfig } from '../config';
import type { Db } from '../db';
import { badRequest, conflict, HttpError } from '../lib/errors';
import { readText, writeFileAtomic } from '../lib/files';
import type { LiveHub } from '../live/hub';
import type { ActivityLog } from '../services/activity';
import { recordJoin, recordLeave } from '../services/seen-players';
import { getSetting, setSetting, type WorldSettings } from '../services/settings';
import { readAllowlist } from './access-files';
import { DEFAULT_PROPERTIES, install, installedVersion, latestRelease } from './installer';
import { logEvent, parseLine, parseRules } from './log-parser';
import { connectionReport, tcpPortInUse } from './network-check';
import { settingsInLevel } from './level-dat';
import { describeProperties, parseProperties, updateProperties } from './properties';

/** Crashes in a row after which the server stays off until someone starts it. */
const MAX_RESTARTS = 5;
/** Running this long means the last crash is over. */
const STABLE_MS = 10 * 60_000;
/** How long the port of the last run may stay busy before the server is started anyway. */
const PORT_WAIT_MS = 120_000;

/** How long the server may take to get its world ready for a backup. */
const SAVE_WAIT_MS = 120_000;
/** What Minecraft uses when level-name is not set. */
const DEFAULT_WORLD = 'Bedrock level';

/** Settings that differ between worlds, with what counts when the shipped file has no default. */
export const WORLD_SETTINGS = { difficulty: 'easy', 'allow-cheats': 'false' } as const;
const WORLD_KEYS = Object.keys(WORLD_SETTINGS) as (keyof typeof WORLD_SETTINGS)[];

const worldIn = (props: Map<string, string>) => props.get('level-name') || DEFAULT_WORLD;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface SavedFile {
  path: string;
  length: number;
}

/** Settings a running server can change, with a command (they are not saved by it). Values are checked before. */
const LIVE_SETTINGS: Record<string, (value: string) => string> = {
  'allow-cheats': (v) => `changesetting allow-cheats ${v}`,
  difficulty: (v) => `changesetting difficulty ${v}`,
  'allow-list': (v) => `allowlist ${v === 'false' ? 'off' : 'on'}`,
};

/**
 * The Minecraft server: installs it, runs it as a child process and knows its state. Actions
 * check at once whether they are possible (and throw), then run on; the live status tells how
 * they go.
 */
export class BedrockService {
  private state: ServerState;
  private child: ChildProcess | undefined;
  private exited: Promise<void> = Promise.resolve();
  private players = new Map<string, OnlinePlayer>();
  private startedAt: Date | null = null;
  private progress: number | null = null;
  private error: ServerStatus['error'] = null;
  private restartAt: Date | null = null;
  private restartTimer: NodeJS.Timeout | undefined;
  private stableTimer: NodeJS.Timeout | undefined;
  private crashes = 0;
  /** Someone asked the running server to stop: its end is not a crash. */
  private stopRequested = false;
  /** Cancels a running installation, or waiting before a start. */
  private work: AbortController | undefined;
  private closing = false;
  /** Files other than server.properties were changed that a running server only reads when it starts. */
  private filesChanged = false;
  /** The settings the running server works with. */
  private applied: Map<string, string> | undefined;

  /** World files are being changed or copied: users can't start or stop the server meanwhile. */
  private reserved = false;
  /** Take the server's answers to commands of the app; true: the line is not shown in the log. */
  private captures = new Set<(text: string) => boolean>();
  private askingRules: Promise<Record<string, string> | null> | undefined;

  private log: LogLine[] = [];
  private nextLogId = 1;
  private unsentLog: LogLine[] = [];
  private flushTimer: NodeJS.Timeout | undefined;

  constructor(
    private config: AppConfig,
    private db: Db,
    private live: LiveHub,
    private logger: FastifyBaseLogger,
    private activity: ActivityLog,
  ) {
    this.state = installedVersion(config.serverDir) ? 'stopped' : 'not_installed';
  }

  /** Last changes to a world's files before the server opens it. */
  readonly beforeStart: { what: string; run: (world: string) => void }[] = [];

  /** Called once at start-up: the server runs again unless someone had stopped it. */
  resume() {
    if (this.state === 'stopped' && getSetting(this.db, 'shouldRun') !== false) this.launch();
  }

  // ---- What it looks like

  private propertiesFile = () => path.join(this.config.serverDir, 'server.properties');
  propertiesText = () => readText(this.propertiesFile()) ?? '';
  /** The file as Mojang shipped it with the installed version. */
  shippedProperties = () => readText(path.join(this.config.serverDir, DEFAULT_PROPERTIES)) ?? '';
  properties = () => parseProperties(this.propertiesText());
  /** The EULA is accepted by EULA=TRUE, or by someone in the web app. */
  private eulaAccepted = () => this.config.eulaAccepted || getSetting(this.db, 'eulaAccepted') === true;

  status(): ServerStatus {
    const props = this.properties();
    return {
      state: this.state,
      version: installedVersion(this.config.serverDir),
      serverName: props.get('server-name') ?? '',
      worldName: props.get('level-name') ?? '',
      port: Number(props.get('server-port')) || 19132,
      maxPlayers: Number(props.get('max-players')) || 10,
      allowList: props.get('allow-list') !== 'false',
      allowListCount: this.allowListCount(),
      players: [...this.players.values()],
      startedAt: this.startedAt?.toISOString() ?? null,
      progress: this.progress,
      restartNeeded: this.restartNeeded(props),
      error: this.error,
      restartAt: this.restartAt?.toISOString() ?? null,
      eulaAccepted: this.eulaAccepted(),
    };
  }

  /** Unset settings count as their default: writing a default down changes nothing. */
  private restartNeeded(now: Map<string, string>): boolean {
    const { applied } = this;
    if (!applied || !this.child) return false;
    if (this.filesChanged) return true;
    const changed = [...new Set([...applied.keys(), ...now.keys()])].filter((key) => applied.get(key) !== now.get(key));
    if (!changed.length) return false;
    const defaults = new Map(describeProperties(this.shippedProperties()).map((s) => [s.key, s.default]));
    return changed.some((key) => (applied.get(key) ?? defaults.get(key)) !== (now.get(key) ?? defaults.get(key)));
  }

  private allowListCount(): number {
    try {
      return readAllowlist(this.config.serverDir).length;
    } catch {
      // Damaged: nobody is on it as far as Minecraft is concerned.
      return 0;
    }
  }

  connection(): ConnectionReport {
    const props = this.properties();
    const { port, allowList, allowListCount } = this.status();
    return connectionReport({
      running: this.state === 'running',
      pid: this.child?.pid,
      port,
      udpPorts: props.get('server-udp-ports') ?? '',
      lanVisible: props.get('enable-lan-visibility') !== 'false',
      allowList,
      allowListCount,
    });
  }

  private publish() {
    this.live.publish({ kind: 'status', status: this.status() });
  }

  private setState(state: ServerState) {
    this.state = state;
    this.publish();
    // Minecraft creates a missing world, and saves when it stops.
    if (state === 'running' || state === 'stopped') this.live.publish({ kind: 'changed', area: 'worlds' });
  }

  // ---- Log

  logLines = () => this.log;

  private addLog(line: Omit<LogLine, 'id' | 'at'>) {
    const full: LogLine = { id: this.nextLogId++, at: new Date().toISOString(), ...line };
    this.log.push(full);
    if (this.log.length > LOG_LIMIT) this.log.splice(0, this.log.length - LOG_LIMIT);
    this.unsentLog.push(full);
    // Lines come in bursts: sent together.
    this.flushTimer ??= setTimeout(() => {
      this.flushTimer = undefined;
      this.live.publish({ kind: 'log', lines: this.unsentLog }, { permission: 'console' });
      this.unsentLog = [];
    }, 100);
  }

  note = (text: string, level: LogLine['level'] = 'info') => this.addLog({ kind: 'app', level, text });

  private onLine(raw: string) {
    // eslint-disable-next-line no-control-regex
    const { level, text } = parseLine(raw.replace(/\u001b\[[0-9;]*m/g, '').trimEnd());
    if (!text || [...this.captures].some((capture) => capture(text))) return;
    this.addLog({ kind: 'server', level, text });
    const event = logEvent(text);
    if (!event) return;
    if (event.type === 'started') {
      if (this.state !== 'starting') return;
      this.startedAt = new Date();
      this.stableTimer = setTimeout(() => (this.crashes = 0), STABLE_MS);
      this.stableTimer.unref();
      this.setState('running');
      return this.keepIdentity();
    }
    const id = event.xuid || event.name;
    if (event.type === 'connected') {
      this.players.set(id, { name: event.name, xuid: event.xuid, since: new Date().toISOString() });
      recordJoin(this.db, event);
    } else this.playerLeft(id);
    this.publish();
    this.live.publish({ kind: 'changed', area: 'players' });
  }

  /**
   * Players trust a server by its key. Minecraft makes a new one at every start until it is told
   * to save it; without that, players would be asked again each time.
   */
  private keepIdentity() {
    if (!fs.existsSync(path.join(this.config.serverDir, 'keys', 'server_identity_key.pem'))) this.send('serveridentity save');
  }

  private playerLeft(id: string) {
    const player = this.players.get(id);
    if (!player) return;
    this.players.delete(id);
    recordLeave(this.db, player);
  }

  // ---- Actions

  assertInstalled() {
    if (this.state === 'installing') throw conflict('The server is being installed', 'busy');
    if (this.state === 'not_installed') throw conflict('The Minecraft server is not installed yet', 'not_installed');
  }

  private assertNotReserved() {
    if (this.reserved) throw conflict('A world is being changed or backed up', 'world_busy');
  }

  setup(input: SetupInput) {
    if (this.state === 'installing') throw conflict('The server is being installed', 'busy');
    if (this.state !== 'not_installed') throw conflict('The Minecraft server is already installed', 'already_installed');
    if (!input.acceptEula && !this.eulaAccepted()) throw badRequest('Accept the Minecraft EULA first', 'eula_required');
    if (input.acceptEula) setSetting(this.db, 'eulaAccepted', true);
    this.error = null;
    this.progress = null;
    const work = (this.work = new AbortController());
    this.setState('installing');
    this.runSetup(input, work.signal).catch((err: unknown) => {
      if (work.signal.aborted) return;
      this.logger.error({ err }, 'installing the Minecraft server failed');
      this.error = err instanceof HttpError ? { code: err.code, params: err.params } : { code: 'internal' };
      this.note(err instanceof Error ? err.message : String(err), 'error');
      this.setState('not_installed');
    });
  }

  private async runSetup(input: SetupInput, signal: AbortSignal) {
    const release = await latestRelease(this.config, signal);
    this.note(`Installing Minecraft server ${release.version}`);
    let sentAt = 0;
    await install(this.config, release, signal, (share) => {
      this.progress = share;
      if (share !== null && Date.now() - sentAt < 300) return;
      sentAt = Date.now();
      this.publish();
    });
    signal.throwIfAborted();
    this.changeProperties({ 'server-name': input.serverName, 'allow-list': String(input.allowList) });
    this.progress = null;
    this.state = 'stopped';
    setSetting(this.db, 'shouldRun', true);
    this.launch();
  }

  /** Writes settings to server.properties; null puts one back to its default. */
  changeProperties(changes: Record<string, string | null>) {
    this.writeProperties(updateProperties(this.propertiesText(), changes));
  }

  /**
   * Replaces server.properties. A running server takes over what it can without a restart. When
   * another world becomes the active one, its own settings come with it.
   */
  writeProperties(text: string) {
    writeFileAtomic(this.propertiesFile(), this.withWorldSettings(text));
    if (this.state === 'running') this.applyLive();
    this.publish();
  }

  // ---- Settings of worlds: in server.properties for the active world, kept by the app for the others

  /** What the app does not know of a world (an uploaded one) is as in its level.dat. */
  private storedSettings(world: string): WorldSettings {
    const all = getSetting(this.db, 'worldSettings') ?? {};
    return { ...this.settingsInFile(world), ...(Object.hasOwn(all, world) ? all[world] : {}) };
  }

  private settingsInFile = (world: string): WorldSettings => settingsInLevel(path.join(this.config.serverDir, 'worlds', world));

  /** null: forget them. */
  private storeSettings(world: string, settings: WorldSettings | null) {
    const others = Object.entries(getSetting(this.db, 'worldSettings') ?? {}).filter(([name]) => name !== world);
    setSetting(this.db, 'worldSettings', Object.fromEntries(settings ? [...others, [world, settings]] : others));
  }

  private settingsIn(props: Map<string, string>): WorldSettings {
    const defaults = new Map(describeProperties(this.shippedProperties()).map((s) => [s.key, s.default]));
    return Object.fromEntries(WORLD_KEYS.map((key) => [key, props.get(key) ?? defaults.get(key) ?? WORLD_SETTINGS[key]]));
  }

  /** On a change of the active world: keeps the settings of the old one, and puts in those of the new one. */
  private withWorldSettings(text: string): string {
    const before = this.properties();
    const after = parseProperties(text);
    if (worldIn(before) === worldIn(after)) return text;
    this.storeSettings(worldIn(before), this.settingsIn(before));
    const own = this.storedSettings(worldIn(after));
    // What was changed together with the world is meant for it.
    const changes = WORLD_KEYS.filter((key) => own[key] !== undefined && before.get(key) === after.get(key)).map((key) => [key, own[key]!]);
    return updateProperties(text, Object.fromEntries(changes));
  }

  worldSettings = (world: string): WorldSettings => (world === this.activeWorld() ? this.settingsIn(this.properties()) : this.storedSettings(world));

  /** Returns what was changed, as text. */
  setWorldSettings(world: string, wanted: WorldSettings): string[] {
    const now = this.worldSettings(world);
    const changes = WORLD_KEYS.filter((key) => wanted[key] !== undefined && wanted[key] !== now[key]).map((key) => [key, wanted[key]!] as const);
    if (!changes.length) return [];
    if (world === this.activeWorld()) this.changeProperties(Object.fromEntries(changes));
    else this.storeSettings(world, { ...now, ...Object.fromEntries(changes) });
    return changes.map(([key, value]) => `${key}=${value}`);
  }

  /** For a new world: one with its name may have been there before. */
  forgetWorldSettings = (world: string) => this.storeSettings(world, null);

  /** After other files took the place of a world's: their settings count, not those of the old world. */
  adoptWorldSettings(world: string) {
    this.forgetWorldSettings(world);
    if (world === this.activeWorld()) this.setWorldSettings(world, this.settingsInFile(world));
  }

  /** After a world got another name. */
  moveWorldSettings(from: string, to: string) {
    // The active world's are in server.properties.
    this.storeSettings(to, to === this.activeWorld() ? null : this.storedSettings(from));
    this.storeSettings(from, null);
  }

  // ---- For work on the worlds (see worlds.ts)

  /** Folder of the world a process has open, or null. */
  openWorld = () => (this.child ? this.applied?.get('level-name') || DEFAULT_WORLD : null);
  activeWorld = () => worldIn(this.properties());

  /** Keeps users from starting or stopping the server while `work` runs. One at a time: see WorldService. */
  async reserve<T>(work: () => Promise<T>): Promise<T> {
    // It may be on its way down or up again right now.
    while (this.state === 'stopping' && !this.closing) await sleep(50);
    this.assertInstalled();
    if (this.closing) throw conflict('The app is shutting down', 'busy');
    this.reserved = true;
    try {
      return await work();
    } finally {
      this.reserved = false;
    }
  }

  /**
   * Runs `work` with the server stopped, then starts it again if it was on. If it can't start with
   * the change, `undo` runs and it starts as before.
   */
  async whileStopped(work: () => Promise<void>, undo: () => Promise<void>, failure: ErrorCode = 'world_start_failed') {
    const wasOn = this.state === 'running' || this.state === 'starting' || (this.state === 'crashed' && this.restartAt !== null);
    await this.halt();
    try {
      await work();
    } catch (err) {
      if (wasOn && !this.closing) this.launch();
      throw err;
    }
    if (!wasOn || this.closing) return;
    this.launch();
    while (this.state === 'starting' && !this.closing) await sleep(50);
    if (this.state !== 'crashed' || this.closing) return;
    const reason = String(this.error?.params?.reason ?? '');
    await this.halt();
    await undo();
    if (!this.closing) this.launch();
    throw conflict('The server did not start with this change', failure, { params: { reason } });
  }

  /**
   * Lets a running server hold its world's files still while `copy` reads them. It gets the files
   * (relative to the world's folder) and how much of each belongs to the saved state.
   */
  async withSavedFiles<T>(copy: (files: SavedFile[]) => Promise<T>): Promise<T> {
    while (this.state === 'starting' && !this.closing) await sleep(50);
    const child = this.child;
    const prefix = `${this.openWorld()}/`;
    if (this.state !== 'running' || !child) throw conflict('The server is not running', 'not_running');
    const write = (command: string) => child.stdin?.write(`${command}\n`);
    let ready = false;
    let files: SavedFile[] | undefined;
    const capture = (text: string) => {
      if (text.startsWith('Data saved.')) return (ready = true);
      if (ready && text.startsWith(prefix)) {
        files ??= [...text.matchAll(/(.+?):(\d+)(?:, |$)/g)].map((m) => ({ path: m[1]!.slice(prefix.length), length: Number(m[2]) }));
        return true;
      }
      return /^(Saving\.\.\.|A previous save has not been completed|Changes to the world are resumed)/.test(text);
    };
    this.captures.add(capture);
    write('save hold');
    try {
      const until = Date.now() + SAVE_WAIT_MS;
      while (!files) {
        if (this.child !== child || Date.now() > until) throw new HttpError(500, 'backup_failed', 'The server did not get its world ready for copying');
        write('save query');
        for (let i = 0; i < 20 && !files; i++) await sleep(50);
      }
      return await copy(files);
    } finally {
      write('save resume');
      setTimeout(() => this.captures.delete(capture), 2000).unref();
    }
  }

  private applyLive() {
    const props = this.properties();
    // Another world is chosen, but the server still runs the old one: that one's settings stay.
    const otherWorld = this.openWorld() !== worldIn(props);
    for (const [key, command] of Object.entries(LIVE_SETTINGS)) {
      if (otherWorld && key in WORLD_SETTINGS) continue;
      const value = props.get(key);
      if (value === undefined || value === this.applied?.get(key)) continue;
      this.send(command(value));
      this.applied?.set(key, value);
    }
  }


  onlinePlayer = (xuid: string) => this.players.get(xuid);

  start() {
    this.assertInstalled();
    this.assertNotReserved();
    if (this.state !== 'stopped' && this.state !== 'crashed') throw conflict('The server is already running', 'already_running');
    this.crashes = 0;
    setSetting(this.db, 'shouldRun', true);
    this.launch();
  }

  /** Stops the server, letting it save. Resolves when it has ended. */
  stop(): Promise<void> {
    this.assertInstalled();
    this.assertNotReserved();
    if (this.state === 'stopping') throw conflict('The server is already stopping', 'busy');
    if (this.state === 'stopped') throw conflict('The server is not running', 'not_running');
    setSetting(this.db, 'shouldRun', false);
    return this.halt();
  }

  restart() {
    this.assertInstalled();
    this.assertNotReserved();
    if (this.state !== 'running' && this.state !== 'starting') throw conflict('The server is not running', 'not_running');
    void this.halt().then(() => {
      if (!this.closing && this.state === 'stopped') this.launch();
    });
  }

  command(command: string, user: string) {
    if (!this.child?.stdin || this.state !== 'running') throw conflict('The server is not running', 'not_running');
    this.addLog({ kind: 'command', level: 'info', text: command, user });
    this.child.stdin.write(`${command}\n`);
  }

  /** Asks the running server for its world's game rules; null: no answer that makes sense. */
  gameRules(): Promise<Record<string, string> | null> {
    if (!this.child?.stdin || this.state !== 'running') throw conflict('The server is not running', 'not_running');
    // Two at a time would take each other's answers.
    return (this.askingRules ??= this.askRules().finally(() => (this.askingRules = undefined)));
  }

  /** Which game rules of the open world are to be changed. Refuses those the server does not have. */
  async checkRules(wanted: Record<string, boolean | number>): Promise<[string, string][]> {
    while (this.state === 'starting' && !this.closing) await sleep(50);
    const now = await this.gameRules();
    if (!now) throw conflict('The server did not tell its game rules', 'busy');
    return Object.entries(wanted).flatMap(([rule, value]): [string, string][] => {
      const current = Object.hasOwn(now, rule) ? now[rule]! : '';
      if (!(typeof value === 'boolean' ? /^(true|false)$/ : /^-?\d+$/).test(current)) throw badRequest(`Unknown game rule ${rule}`);
      return current === String(value) ? [] : [[rule, String(value)]];
    });
  }

  setRules(rules: [string, string][]) {
    if (rules.length && this.state !== 'running') throw conflict('The server is not running', 'not_running');
    for (const [rule, value] of rules) this.send(`gamerule ${rule} ${value}`);
  }

  private async askRules() {
    const rules = new Map<string, string>();
    const capture = (text: string) => {
      const pairs = parseRules(text);
      for (const [name, value] of pairs ?? []) rules.set(name, value);
      return pairs !== null;
    };
    this.captures.add(capture);
    try {
      this.child?.stdin?.write('gamerule\n');
      for (let i = 0; i < 60 && !rules.size; i++) await sleep(50);
      // In case they come in several lines.
      if (rules.size) await sleep(100);
      return rules.size ? Object.fromEntries(rules) : null;
    } finally {
      this.captures.delete(capture);
    }
  }

  /** Commands of the app itself: shown in the log without a user. */
  private send(command: string) {
    this.note(command);
    this.child?.stdin?.write(`${command}\n`);
  }

  /** Add-ons or their settings were changed: a running server has to be restarted to use them. */
  needsRestart() {
    if (!this.child) return;
    this.filesChanged = true;
    this.publish();
  }

  /** Tells the players something in the chat. */
  say(text: string) {
    if (this.state === 'running') this.send(`say ${text}`);
  }

  /** Makes a running server read a file again that the app changed. */
  reload(what: 'allowlist' | 'permission') {
    if (this.state === 'running') this.send(`${what} reload`);
    this.publish();
  }

  /** For the end of the app: saves and stops the server; it starts again with the app. */
  async close() {
    this.closing = true;
    this.work?.abort();
    await this.halt();
    clearTimeout(this.flushTimer);
  }

  // ---- The process

  private clearRestart() {
    clearTimeout(this.restartTimer);
    this.restartAt = null;
  }

  private launch() {
    this.clearRestart();
    this.stopRequested = false;
    this.error = null;
    const work = (this.work = new AbortController());
    this.setState('starting');
    void this.portFree(work.signal).then(() => {
      if (!work.signal.aborted) this.spawn();
    });
  }

  /** The last run's connections can keep the port busy for a while, and Minecraft would fail to open it. */
  private async portFree(signal: AbortSignal) {
    const { port } = this.status();
    const until = Date.now() + PORT_WAIT_MS;
    if (tcpPortInUse(port)) this.note(`Waiting for port ${port} to become free`);
    while (!signal.aborted && Date.now() < until && tcpPortInUse(port)) await new Promise((r) => setTimeout(r, 500));
  }

  private spawn() {
    for (const { what, run } of this.beforeStart) {
      try {
        run(this.activeWorld());
      } catch (err) {
        // The world is more important than what the app adds to it.
        this.note(`The ${what} could not be prepared: ${err instanceof Error ? err.message : String(err)}`, 'error');
      }
    }
    this.applied = this.properties();
    this.filesChanged = false;
    const [program, ...args] = this.config.bdsCommand as [string, ...string[]];
    const child = spawn(program, args, {
      cwd: this.config.serverDir,
      stdio: ['pipe', 'pipe', 'pipe'],
      // The server brings its own libraries along.
      env: { ...process.env, LD_LIBRARY_PATH: '.' },
      // Ctrl+C in a terminal goes to the app, which stops the server properly.
      detached: process.platform !== 'win32',
    });
    this.child = child;
    // Writing to a server that just ended: its end is dealt with below.
    child.stdin.on('error', () => undefined);
    for (const stream of [child.stdout, child.stderr]) createInterface({ input: stream }).on('line', (line) => this.onLine(line));
    this.exited = new Promise((resolve) => {
      let done = false;
      const end = (reason: string) => {
        if (done) return;
        done = true;
        this.onExit(reason);
        resolve();
      };
      child.once('error', (err) => end(err.message));
      // close, not exit: the last lines have been read then.
      child.once('close', (code, signal) => end(signal ? `signal ${signal}` : `code ${code}`));
    });
  }

  private onExit(reason: string) {
    const wasStarting = this.state === 'starting';
    this.child = undefined;
    for (const id of [...this.players.keys()]) this.playerLeft(id);
    this.startedAt = null;
    clearTimeout(this.stableTimer);
    if (this.stopRequested) return this.setState('stopped');

    this.crashes++;
    this.note(`The server ended unexpectedly (${reason})`, 'error');
    this.activity.record('server_crashed', { reason });
    this.error = { code: wasStarting ? 'start_failed' : 'crashed', params: { reason } };
    if (this.crashes <= MAX_RESTARTS) {
      const delay = this.config.restartDelayMs * 2 ** (this.crashes - 1);
      this.restartAt = new Date(Date.now() + delay);
      this.restartTimer = setTimeout(() => this.launch(), delay);
    }
    this.setState('crashed');
  }

  private async halt() {
    this.clearRestart();
    const child = this.child;
    this.stopRequested = true;
    if (!child) {
      // Waiting for the port, waiting to restart, or off already.
      this.work?.abort();
      if (this.state === 'starting' || this.state === 'crashed') {
        this.error = null;
        this.setState('stopped');
      }
      return;
    }
    if (this.state !== 'stopping') {
      this.setState('stopping');
      child.stdin?.write('stop\n');
    }
    const kill = setTimeout(() => {
      this.note('The server did not stop in time and was ended', 'warn');
      child.kill('SIGKILL');
    }, this.config.stopTimeoutMs);
    await this.exited;
    clearTimeout(kill);
  }
}
