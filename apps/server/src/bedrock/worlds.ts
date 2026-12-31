import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { FastifyBaseLogger } from 'fastify';
import { BACKUP_KINDS, DEFAULT_BACKUP_SETTINGS, GAME_MODES, NO_ACHIEVEMENTS, worldNameSchema, type BackupDto, type BackupKind, type BackupSettings, type NoAchievements, type WorldDto, type WorldOptionsDto, type WorldOptionsInput, type WorldsDto } from '@bedrock/shared';
import type { AppConfig } from '../config';
import type { Db } from '../db';
import { badRequest, conflict, HttpError, notFound } from '../lib/errors';
import { readText, writeFileAtomic } from '../lib/files';
import { createZip, extractZip } from '../lib/zip';
import type { LiveHub } from '../live/hub';
import { seenPlayers } from '../services/seen-players';
import type { ActivityLog } from '../services/activity';
import { getSetting, setSetting } from '../services/settings';
import { PICTURES_DIR, PICTURES_PACK } from './pictures';
import { PLANS_DIR, PLANS_PACK } from './plans';
import { changeLevel, describeLevel, levelFile, nameWorld, readLevel, serializeLevel, summarizeLevel } from './level-dat';
import { WORLD_SETTINGS, type BedrockService, type SavedFile } from './service';

const EXTENSION = '.mcworld';
/** "<world>.<2026-12-25T004654Z>.<kind>.mcworld"; the world's name can contain dots itself. */
const BACKUP_NAME = new RegExp(`^(.+)\\.(\\d{4}-\\d\\d-\\d\\dT\\d{6}Z)\\.(${BACKUP_KINDS.join('|')})\\${EXTENSION}$`);
const PARTIAL = '.partial-';
const CHECK_EVERY_MS = 5 * 60_000;

/** Made by the app: Minecraft need not list them among a world's files. */
const APP_FOLDERS = [PICTURES_DIR, PLANS_DIR, ...[PICTURES_PACK, PLANS_PACK].flatMap((pack) => [`behavior_packs/${pack}`, `resource_packs/${pack}`])];

const NOTHING_KNOWN = { gameMode: null, difficulty: null, noAchievements: null };

const rm = (target: string) => fs.promises.rm(target, { recursive: true, force: true, maxRetries: 5 });
const exists = (target: string) => fs.existsSync(target);

/** All files below a folder, with "/" between folders. */
async function filesIn(dir: string): Promise<SavedFile[]> {
  const entries = await fs.promises.readdir(dir, { recursive: true, withFileTypes: true });
  const files: SavedFile[] = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const full = path.join(entry.parentPath, entry.name);
    // Minecraft may just have removed it.
    const stat = await fs.promises.stat(full).catch(() => null);
    if (stat) files.push({ path: path.relative(dir, full).replaceAll('\\', '/'), length: stat.size });
  }
  return files;
}

/** Finds the world in an unpacked archive: at the top, or in a folder of its own. */
function findWorld(dir: string): string {
  let level = [dir];
  for (let depth = 0; depth < 4 && level.length; depth++) {
    const found = level.filter((d) => exists(path.join(d, 'level.dat')));
    if (found.length > 1) throw badRequest('The file contains several worlds', 'world_invalid');
    if (found[0]) {
      if (fs.statSync(path.join(found[0], 'db'), { throwIfNoEntry: false })?.isDirectory()) return found[0];
      const java = exists(path.join(found[0], 'region')) || exists(path.join(found[0], 'dimensions'));
      throw java ? badRequest('This is a world of the Java edition', 'world_java') : badRequest('The file contains no complete Bedrock world', 'world_invalid');
    }
    level = level.flatMap((d) => fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(d, e.name)));
  }
  throw badRequest('The file contains no Bedrock world', 'world_invalid');
}

/** Worlds (folders in server/worlds) and their backups (.mcworld files in backups/). */
export class WorldService {
  private worldsDir: string;
  private backupsDir: string;
  private workDir: string;
  /** Work on worlds runs one after the other. */
  private queue: Promise<unknown> = Promise.resolve();
  private running = 0;
  private timer: NodeJS.Timeout;

  constructor(
    private config: AppConfig,
    private db: Db,
    private live: LiveHub,
    private bedrock: BedrockService,
    private logger: FastifyBaseLogger,
    private activity: ActivityLog,
  ) {
    this.worldsDir = path.join(config.serverDir, 'worlds');
    this.backupsDir = path.join(config.dataDir, 'backups');
    this.workDir = path.join(config.dataDir, '.work');
    // Left over when the app was ended in the middle of something.
    fs.rmSync(this.workDir, { recursive: true, force: true });
    if (exists(this.backupsDir)) {
      for (const name of fs.readdirSync(this.backupsDir)) if (name.startsWith(PARTIAL)) fs.rmSync(path.join(this.backupsDir, name), { force: true });
    }
    // Also for worlds that were renamed or copied some other way.
    bedrock.beforeStart.push({ what: 'name of the world', run: (world) => exists(this.dirOf(world)) && nameWorld(this.dirOf(world), world) });
    this.timer = setInterval(() => void this.automaticBackup(), CHECK_EVERY_MS);
    this.timer.unref();
  }

  close() {
    clearInterval(this.timer);
  }

  // ---- What there is

  dirOf = (world: string) => path.join(this.worldsDir, world);
  private publish = () => this.live.publish({ kind: 'changed', area: 'worlds' });

  names(): string[] {
    if (!exists(this.worldsDir)) return [];
    return fs.readdirSync(this.worldsDir, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name);
  }

  settings = (): BackupSettings => getSetting(this.db, 'backups') ?? DEFAULT_BACKUP_SETTINGS;

  async saveSettings(settings: BackupSettings) {
    setSetting(this.db, 'backups', settings);
    await this.prune();
    this.publish();
  }

  backups(): BackupDto[] {
    if (!exists(this.backupsDir)) return [];
    const found = fs.readdirSync(this.backupsDir).flatMap((id): BackupDto[] => {
      const m = BACKUP_NAME.exec(id);
      const stat = m && fs.statSync(path.join(this.backupsDir, id), { throwIfNoEntry: false });
      if (!m || !stat) return [];
      const createdAt = m[2]!.replace(/T(\d\d)(\d\d)(\d\d)Z/, 'T$1:$2:$3.000Z');
      return [{ id, world: m[1]!, kind: m[3] as BackupKind, createdAt, size: stat.size }];
    });
    return found.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async list(): Promise<WorldsDto> {
    this.bedrock.assertInstalled();
    const active = this.bedrock.activeWorld();
    const names = this.names();
    if (!names.includes(active)) names.push(active);
    const worlds = await Promise.all(
      names.map(async (name) => {
        const dir = this.dirOf(name);
        if (!exists(dir)) return { name, active: true, size: null, modified: null, ...NOTHING_KNOWN };
        const files = await filesIn(dir);
        const modified = fs.statSync(path.join(dir, 'level.dat'), { throwIfNoEntry: false })?.mtime.toISOString() ?? null;
        return { name, active: name === active, size: files.reduce((sum, f) => sum + f.length, 0), modified, ...this.summary(name) };
      }),
    );
    worlds.sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name));
    const { bavail, bsize } = await fs.promises.statfs(this.config.dataDir);
    return { worlds, backups: this.backups(), settings: this.settings(), busy: this.running > 0, free: bavail * bsize };
  }

  /** Otherwise the server keeps to the mode in the world's level.dat. */
  private forcedGameMode() {
    const props = this.bedrock.properties();
    return props.get('force-gamemode') === 'true' ? GAME_MODES.find((mode) => mode === props.get('gamemode')) : undefined;
  }

  private summary(world: string): Pick<WorldDto, 'gameMode' | 'difficulty' | 'noAchievements'> {
    const { difficulty = null, 'allow-cheats': cheats } = this.bedrock.worldSettings(world);
    try {
      const level = summarizeLevel(readLevel(this.dirOf(world)));
      const gameMode = (world === this.bedrock.activeWorld() ? this.forcedGameMode() : undefined) ?? level.gameMode;
      const reasons: Record<NoAchievements, boolean> = { locked: level.locked, creative: gameMode === 'creative', cheats: cheats === 'true', experiments: level.experiments };
      return { gameMode, difficulty, noAchievements: NO_ACHIEVEMENTS.filter((reason) => reasons[reason]) };
    } catch {
      // A damaged file: the other worlds are shown all the same.
      return { ...NOTHING_KNOWN, difficulty };
    }
  }

  // ---- Doing things in turn

  /** Runs work on worlds or the server's files, one after the other. */
  exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = async () => {
      this.running++;
      this.publish();
      try {
        return await this.bedrock.reserve(work);
      } catch (err) {
        throw this.readable(err);
      } finally {
        this.running--;
        this.publish();
      }
    };
    const result = this.queue.then(run);
    this.queue = result.catch(() => undefined);
    return result;
  }

  private readable(err: unknown) {
    if ((err as NodeJS.ErrnoException).code === 'ENOSPC') return new HttpError(507, 'disk_full', 'There is not enough free disk space');
    return err;
  }

  /** A folder for one job, on the same file system as the worlds; gone afterwards. */
  async withWorkDir<T>(work: (dir: string) => Promise<T>): Promise<T> {
    const dir = path.join(this.workDir, randomUUID());
    await fs.promises.mkdir(dir, { recursive: true });
    try {
      return await work(dir);
    } catch (err) {
      throw this.readable(err);
    } finally {
      await rm(dir).catch((err: unknown) => this.logger.warn({ err }, 'could not remove a work folder'));
    }
  }

  private assertExists(world: string) {
    if (!this.names().includes(world)) throw notFound('This world does not exist', 'world_not_found');
  }

  private nameTaken(name: string) {
    const lower = name.toLowerCase();
    return [...this.names(), this.bedrock.activeWorld()].some((n) => n.toLowerCase() === lower);
  }

  private assertFree(name: string) {
    if (this.nameTaken(name)) throw conflict('There is a world with this name already', 'world_exists');
  }

  /** Reads a world's files in a consistent state, also while the server uses it. */
  private async withFiles<T>(world: string, read: (files: SavedFile[]) => Promise<T>): Promise<T> {
    if (this.bedrock.openWorld() === world) {
      return this.bedrock.withSavedFiles(async (files) => {
        const listed = new Set(files.map((f) => f.path));
        const own = await Promise.all(
          APP_FOLDERS.map(async (folder) => {
            const dir = path.join(this.dirOf(world), folder);
            return exists(dir) ? (await filesIn(dir)).map((f) => ({ ...f, path: `${folder}/${f.path}` })) : [];
          }),
        );
        return read([...files, ...own.flat().filter((f) => !listed.has(f.path))]);
      });
    }
    return read(await filesIn(this.dirOf(world)));
  }

  private zip = (world: string, target: string) =>
    this.withFiles(world, (files) => createZip(target, files.map((f) => ({ name: f.path, file: path.join(this.dirOf(world), f.path), length: f.length }))));

  // ---- Backups

  /** Must run inside `exclusive`. */
  async makeBackup(world: string, kind: BackupKind) {
    await fs.promises.mkdir(this.backupsDir, { recursive: true });
    const partial = path.join(this.backupsDir, `${PARTIAL}${randomUUID()}`);
    let id: string;
    try {
      await this.zip(world, partial);
      // Two within a second: the later one gets the next free second.
      let at = Date.now();
      do {
        id = `${world}.${new Date(at).toISOString().replace(/\.\d+Z$/, 'Z').replace(/T(\d\d):(\d\d):(\d\d)/, 'T$1$2$3')}.${kind}${EXTENSION}`;
        at += 1000;
      } while (exists(path.join(this.backupsDir, id)));
      await fs.promises.rename(partial, path.join(this.backupsDir, id));
    } catch (err) {
      await rm(partial);
      const known = this.readable(err);
      if (known instanceof HttpError) throw known;
      this.logger.error({ err }, 'a backup failed');
      throw new HttpError(500, 'backup_failed', 'The backup failed');
    }
    this.bedrock.note(`Backup of the world "${world}" made (${kind})`);
    await this.prune();
    return path.join(this.backupsDir, id);
  }

  /** Removes the oldest backups the app made by itself. Those made by users stay. */
  private async prune() {
    const { keep } = this.settings();
    const count = new Map<string, number>();
    for (const { id, world, kind } of this.backups()) {
      if (kind === 'manual') continue;
      const group = `${kind === 'automatic'}/${world}`;
      const n = (count.get(group) ?? 0) + 1;
      count.set(group, n);
      if (n > keep) await rm(path.join(this.backupsDir, id));
    }
  }

  backup = (world: string) =>
    this.exclusive(async () => {
      this.assertExists(world);
      await this.makeBackup(world, 'manual');
    });

  /** Runs by the clock; does something when it is time and someone has played since the last backup. */
  async automaticBackup() {
    const { everyHours } = this.settings();
    const { state, players } = this.bedrock.status();
    const world = this.bedrock.activeWorld();
    if (!everyHours || this.running || !['running', 'stopped'].includes(state) || !this.names().includes(world)) return;
    const last = this.backups().find((b) => b.world === world);
    const lastAt = last ? new Date(last.createdAt).getTime() : 0;
    if (Date.now() - lastAt < everyHours * 3_600_000) return;
    if (!players.length && !seenPlayers(this.db).some((p) => p.lastSeen.getTime() > lastAt)) return;
    try {
      await this.exclusive(() => this.makeBackup(world, 'automatic'));
      this.activity.record('backup_made', { name: world });
    } catch (err) {
      this.logger.error({ err }, 'the automatic backup failed');
      this.activity.record('backup_failed', { name: world });
      this.bedrock.note(`The automatic backup failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  }

  /** The file of a backup. Only names from the list are accepted, so an id can't lead elsewhere. */
  backupFile(id: string): { file: string; backup: BackupDto } {
    const backup = this.backups().find((b) => b.id === id);
    if (!backup) throw notFound('This backup does not exist', 'backup_not_found');
    return { file: path.join(this.backupsDir, id), backup };
  }

  deleteBackup = (id: string) =>
    this.exclusive(async () => {
      await rm(this.backupFile(id).file);
    });

  // ---- Options in level.dat

  async options(world: string): Promise<WorldOptionsDto> {
    this.bedrock.assertInstalled();
    this.assertExists(world);
    const inUse = this.bedrock.openWorld() === world;
    const described = describeLevel(readLevel(this.dirOf(world)));
    const { difficulty = null, 'allow-cheats': cheats } = this.bedrock.worldSettings(world);
    return { ...described, inUse, rules: inUse ? await this.openRules() : described.rules, difficulty, cheats: cheats === undefined ? null : cheats === 'true', forcedGameMode: this.forcedGameMode() ?? null };
  }

  /** The server keeps newer values than the file. */
  private async openRules(): Promise<WorldOptionsDto['rules']> {
    if (this.bedrock.status().state !== 'running') return null;
    const rules = await this.bedrock.gameRules();
    return rules && Object.fromEntries(Object.entries(rules).map(([rule, v]) => [rule, v === 'true' ? true : v === 'false' ? false : /^-?\d+$/.test(v) ? Number(v) : v]));
  }

  /** Returns what was changed, as text. Only changes in level.dat need a backup and a restart. */
  setOptions = (world: string, { difficulty, cheats, rules = {}, ...inFile }: WorldOptionsInput) =>
    this.exclusive(async () => {
      this.assertExists(world);
      // The running server takes game rules as commands, and would overwrite them in the file.
      const live = this.bedrock.openWorld() === world && Object.keys(rules).length > 0;
      const commands = live ? await this.bedrock.checkRules(rules) : [];
      const changes = await this.changeFile(world, live ? inFile : { ...inFile, rules });
      // Some rules need cheats: set those while cheats are on.
      if (cheats === false) this.bedrock.setRules(commands);
      changes.push(...commands.map(([rule, value]) => `${rule}=${value}`));
      const settings = this.bedrock.setWorldSettings(world, { difficulty, 'allow-cheats': cheats === undefined ? undefined : String(cheats) });
      if (cheats !== false) this.bedrock.setRules(commands);
      if (settings.length) this.live.publish({ kind: 'changed', area: 'settings' });
      return [...changes, ...settings];
    });

  private async changeFile(world: string, input: WorldOptionsInput): Promise<string[]> {
    // Before the server is stopped: is it possible, and is there anything to do?
    if (!changeLevel(readLevel(this.dirOf(world)), input).length) return [];
    const file = levelFile(this.dirOf(world));
    let before: Buffer | undefined;
    let changes: string[] = [];
    const work = async () => {
      await this.makeBackup(world, 'before-change');
      // Read again: Minecraft writes it when it stops.
      before = fs.readFileSync(file);
      const level = readLevel(this.dirOf(world));
      changes = changeLevel(level, input);
      writeFileAtomic(file, serializeLevel(level));
    };
    const undo = async () => {
      if (before) writeFileAtomic(file, before);
    };
    if (this.bedrock.openWorld() === world) await this.bedrock.whileStopped(work, undo);
    else await work();
    // The Add-ons page shows whether an experiment is missing.
    this.live.publish({ kind: 'changed', area: 'addons' });
    return changes;
  }

  // ---- Changing worlds

  /** Makes a world the server's. One that does not exist yet is created by Minecraft. */
  private async activate(world: string, more: Record<string, string> = {}) {
    const before = this.bedrock.propertiesText();
    await this.bedrock.whileStopped(
      async () => this.bedrock.changeProperties({ 'level-name': world, ...more }),
      async () => this.bedrock.writeProperties(before),
    );
    // Its difficulty and cheats came with it.
    this.live.publish({ kind: 'changed', area: 'settings' });
  }

  switchTo = (world: string) =>
    this.exclusive(async () => {
      this.assertExists(world);
      if (world !== this.bedrock.activeWorld() || (this.bedrock.openWorld() ?? world) !== world) await this.activate(world);
    });

  create = (name: string, seed: string) =>
    this.exclusive(async () => {
      this.assertFree(name);
      this.bedrock.forgetWorldSettings(name);
      // Not those of the world used before: cheats or creative would cost the new one its achievements
      // for good. A forced game mode is meant for every world. Game rules are in the world's own files.
      const gamemode = this.forcedGameMode() ?? 'survival';
      await this.activate(name, { 'level-seed': seed, gamemode, ...WORLD_SETTINGS });
    });

  rename = (world: string, name: string) =>
    this.exclusive(async () => {
      this.assertExists(world);
      if (name === world) return;
      if (name.toLowerCase() !== world.toLowerCase()) this.assertFree(name);
      const active = this.bedrock.activeWorld() === world;
      const move = async (from: string, to: string) => {
        await fs.promises.rename(this.dirOf(from), this.dirOf(to));
        nameWorld(this.dirOf(to), to);
        if (active) {
          // The same world: it keeps its settings, whatever a former one with this name had.
          this.bedrock.forgetWorldSettings(to);
          this.bedrock.changeProperties({ 'level-name': to });
        }
      };
      if (this.bedrock.openWorld() === world) await this.bedrock.whileStopped(() => move(world, name), () => move(name, world));
      else await move(world, name);
      this.bedrock.moveWorldSettings(world, name);
      // They belong to the world, not to its old name.
      for (const { id } of this.backups().filter((b) => b.world === world)) {
        const target = path.join(this.backupsDir, name + id.slice(world.length));
        if (!exists(target)) await fs.promises.rename(path.join(this.backupsDir, id), target);
      }
    });

  duplicate = (world: string, name: string) =>
    this.exclusive(async () => {
      this.assertExists(world);
      this.assertFree(name);
      await this.withWorkDir(async (work) => {
        await this.withFiles(world, async (files) => {
          for (const f of files) {
            const target = path.join(work, 'world', f.path);
            await fs.promises.mkdir(path.dirname(target), { recursive: true });
            await fs.promises.copyFile(path.join(this.dirOf(world), f.path), target);
            await fs.promises.truncate(target, f.length);
          }
        });
        await this.place(path.join(work, 'world'), name);
      });
      this.bedrock.forgetWorldSettings(name);
      this.bedrock.setWorldSettings(name, this.bedrock.worldSettings(world));
    });

  remove = (world: string) =>
    this.exclusive(async () => {
      this.assertExists(world);
      if (world === this.bedrock.activeWorld() || world === this.bedrock.openWorld()) throw conflict('The server uses this world', 'world_active');
      await this.makeBackup(world, 'before-delete');
      await rm(this.dirOf(world));
    });

  private async place(from: string, name: string) {
    await fs.promises.mkdir(this.worldsDir, { recursive: true });
    await fs.promises.rename(from, this.dirOf(name));
    nameWorld(this.dirOf(name), name);
  }

  /** Puts new files in place of a world. The old ones are backed up, and come back if the server can't start with the new. */
  private async replaceWith(source: string, world: string, work: string, kind: 'before-replace' | 'before-restore') {
    const settings = this.bedrock.worldSettings(world);
    const old = path.join(work, 'old');
    const swap = async () => {
      await this.makeBackup(world, kind);
      await fs.promises.rename(this.dirOf(world), old);
      try {
        await this.place(source, world);
        // Another world with its own settings; a backup is the same world.
        if (kind === 'before-replace') this.bedrock.adoptWorldSettings(world);
      } catch (err) {
        await rm(this.dirOf(world));
        await fs.promises.rename(old, this.dirOf(world));
        throw err;
      }
    };
    const undo = async () => {
      await rm(this.dirOf(world));
      await fs.promises.rename(old, this.dirOf(world));
      this.bedrock.setWorldSettings(world, settings);
    };
    if (this.bedrock.openWorld() === world || this.bedrock.activeWorld() === world) await this.bedrock.whileStopped(swap, undo);
    else await swap();
  }

  /** Puts a world's files back from a backup, without another backup. The server must be stopped. */
  async putBack(world: string, backup: string) {
    await this.withWorkDir(async (work) => {
      const source = await this.unpack(backup, work);
      await rm(this.dirOf(world));
      await this.place(source, world);
    });
  }

  private async unpack(archive: string, work: string): Promise<string> {
    const dir = path.join(work, 'files');
    await fs.promises.mkdir(dir);
    try {
      await extractZip(archive, dir, { maxBytes: this.config.maxUploadBytes * 4, maxEntries: 500_000 });
    } catch (err) {
      const known = this.readable(err);
      if (known instanceof HttpError) throw known;
      this.logger.info({ err }, 'an uploaded world could not be unpacked');
      throw badRequest('This is not a world file, or it is damaged', 'world_invalid');
    }
    return findWorld(dir);
  }

  /** Writes an upload to disk, up to the limit. */
  async receive(body: Readable, work: string, maxBytes = this.config.maxUploadBytes): Promise<string> {
    const file = path.join(work, 'upload.zip');
    let bytes = 0;
    const limit = new Transform({
      transform(chunk: Buffer, _enc, done) {
        bytes += chunk.length;
        done(bytes > maxBytes ? new HttpError(413, 'too_large', 'The file is too large') : null, chunk);
      },
    });
    await pipeline(body, limit, fs.createWriteStream(file));
    return file;
  }

  /** Takes in an uploaded .mcworld or .zip file and returns the world's name. */
  upload(body: Readable, { replace, name, file }: { replace?: string; name?: string; file?: string }): Promise<string> {
    this.bedrock.assertInstalled();
    // Known now rather than after a long upload; checked again when it is this one's turn.
    if (replace) this.assertExists(replace);
    else if (name) this.assertFree(name);
    return this.withWorkDir(async (work) => {
      const archive = await this.receive(body, work);
      const source = await this.unpack(archive, work);
      await rm(archive);
      return this.exclusive(async () => {
        if (replace) {
          this.assertExists(replace);
          await this.replaceWith(source, replace, work, 'before-replace');
          this.live.publish({ kind: 'changed', area: 'settings' });
          return replace;
        }
        if (name) this.assertFree(name);
        const target = name ?? this.freeName(readText(path.join(source, 'levelname.txt')) ?? '', file ?? '');
        await this.place(source, target);
        this.bedrock.forgetWorldSettings(target);
        return target;
      });
    });
  }

  /** The first usable of some names, with a number if it is taken. */
  private freeName(...candidates: string[]): string {
    const usable = candidates
      // eslint-disable-next-line no-control-regex
      .map((c) => c.replace(/\.(mcworld|zip)$/i, '').replace(/[;/`?*\\<>|":\u0000-\u001f\u007f\u2028\u2029]/g, ' ').replace(/§./g, '').replace(/\s+/g, ' ').replace(/^[\s.]+|[\s.]+$/g, '').slice(0, 56).trim())
      .find((c) => worldNameSchema.safeParse(c).success);
    const base = usable ?? 'World';
    let name = base;
    for (let n = 2; this.nameTaken(name); n++) name = `${base} (${n})`;
    return name;
  }

  restore = (id: string) =>
    this.exclusive(async () => {
      const { file, backup } = this.backupFile(id);
      await this.withWorkDir(async (work) => {
        const source = await this.unpack(file, work);
        if (this.names().includes(backup.world)) await this.replaceWith(source, backup.world, work, 'before-restore');
        else await this.place(source, backup.world);
      });
    });

  /** A fresh copy of a world as a file, for downloading. `done` must be called afterwards. */
  export = (world: string) =>
    this.exclusive(async () => {
      this.assertExists(world);
      const dir = path.join(this.workDir, randomUUID());
      const file = path.join(dir, 'world.zip');
      await fs.promises.mkdir(dir, { recursive: true });
      try {
        await this.zip(world, file);
      } catch (err) {
        await rm(dir);
        throw err;
      }
      return { file, done: () => void rm(dir).catch(() => undefined) };
    });
}
