import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { BETA_APIS, PACK_TYPES, type AddonsDto, type PackDto, type PackType, type ScriptConfigInput, type WorldPacksInput } from '@bedrock/shared';
import type { AppConfig } from '../config';
import type { Db } from '../db';
import { badRequest, conflict, HttpError, notFound } from '../lib/errors';
import { readText, writeFileAtomic } from '../lib/files';
import { parseLooseJson } from '../lib/json';
import { extractZip } from '../lib/zip';
import type { LiveHub } from '../live/hub';
import { getSetting, setSetting } from '../services/settings';
import { experimentOn, readLevel } from './level-dat';
import { installedVersion, shippedPacks } from './installer';
import { picturePacks, PICTURES_PACK } from './pictures';
import { planPacks, PLANS_PACK } from './plans';
import type { BedrockService } from './service';
import { PACK_FOLDER, readEntries, samePack, writeEntries, type PackEntry } from './world-packs';
import type { WorldService } from './worlds';

/** Module types of a manifest → the kind of pack. */
const MODULE_TYPES: Record<string, PackType> = { data: 'behavior', script: 'behavior', javascript: 'behavior', client_data: 'behavior', resources: 'resource' };
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

interface Pack extends Omit<PackDto, 'size' | 'hasIcon' | 'link' | 'world'> {
  dir: string;
  /** As written in the manifest: [1, 0, 0] or "1.0.0". Worlds must name exactly this. */
  rawVersion: unknown;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown) => (typeof v === 'string' ? v : '');
const list = (v: unknown) => (Array.isArray(v) ? v.filter(isObject) : []);

/** Reads a pack's manifest; null: there is none that Minecraft could use. */
function readPack(dir: string): Pack | 'unsupported' | null {
  let manifest: unknown;
  try {
    manifest = parseLooseJson(readText(path.join(dir, 'manifest.json')) ?? '');
  } catch {
    return null;
  }
  if (!isObject(manifest) || !isObject(manifest.header)) return null;
  const { header } = manifest;
  const id = text(header.uuid).toLowerCase();
  const { version } = header;
  const versionOk = (Array.isArray(version) && version.length === 3 && version.every(Number.isInteger)) || (typeof version === 'string' && /^\d[\w.+-]{0,40}$/.test(version));
  if (!UUID.test(id) || !versionOk) return null;
  const type = list(manifest.modules).map((m) => MODULE_TYPES[text(m.type)]).find(Boolean);
  if (!type) return 'unsupported';

  // Names are often keys into the pack's own texts.
  let texts: Map<string, string> | undefined;
  const readable = (value: unknown) => {
    texts ??= new Map(
      (readText(path.join(dir, 'texts', 'en_US.lang')) ?? '').split(/\r?\n/).flatMap((line) => {
        const at = line.indexOf('=');
        return at > 0 ? [[line.slice(0, at).trim(), line.slice(at + 1).replace(/\t+#.*$/, '').trim()] as const] : [];
      }),
    );
    const key = text(value);
    return (texts.get(key) ?? key).replace(/§./g, '').trim().slice(0, 500);
  };
  const dependencies = list(manifest.dependencies);
  return {
    id,
    type,
    name: readable(header.name) || path.basename(dir),
    description: readable(header.description),
    version: Array.isArray(version) ? version.join('.') : String(version),
    rawVersion: version,
    needs: dependencies.map((d) => text(d.uuid).toLowerCase()).filter(Boolean),
    modules: [...new Set(dependencies.map((d) => text(d.module_name)).filter(Boolean))],
    beta: dependencies.some((d) => /-(beta|internal)/.test(text(d.version)) || text(d.version) === 'beta'),
    dir,
  };
}

const subfolders = (dir: string) =>
  fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(dir, e.name)) : [];

function folderSize(dir: string): number {
  let sum = 0;
  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) sum += fs.statSync(path.join(entry.parentPath, entry.name), { throwIfNoEntry: false })?.size ?? 0;
  }
  return sum;
}

/** Behavior and resource packs, and which of them each world uses. */
export class AddonService {
  /** Ids of Mojang's packs, for the installed version. */
  private shipped: { version: string | null; ids: Set<string> } | undefined;

  constructor(
    private config: AppConfig,
    private db: Db,
    private live: LiveHub,
    private bedrock: BedrockService,
    private worlds: WorldService,
  ) {}

  private publish = () => this.live.publish({ kind: 'changed', area: 'addons' });
  private configFile = (name: string) => path.join(this.config.serverDir, 'config', 'default', name);

  private shippedIds(): Set<string> {
    const version = installedVersion(this.config.serverDir);
    if (this.shipped?.version !== version) {
      const packs = shippedPacks(this.config.serverDir).map((rel) => readPack(path.join(this.config.serverDir, rel)));
      this.shipped = { version, ids: new Set(packs.flatMap((p) => (p && p !== 'unsupported' ? [p.id] : []))) };
    }
    return this.shipped!.ids;
  }

  private packsIn(root: string, skip: Set<string> = new Set()): Pack[] {
    return PACK_TYPES.flatMap((type) =>
      subfolders(path.join(root, PACK_FOLDER[type])).flatMap((dir) => {
        if (skip.has(`${PACK_FOLDER[type]}/${path.basename(dir)}`)) return [];
        const pack = readPack(dir);
        return pack && pack !== 'unsupported' && pack.type === type ? [pack] : [];
      }),
    );
  }

  /** Installed packs without Mojang's. */
  private installed = () => this.packsIn(this.config.serverDir, new Set(shippedPacks(this.config.serverDir)));

  /** Ids of the packs that the app makes for a world. */
  private generated = (world: string) => [picturePacks, planPacks].flatMap((ids) => ids(this.worlds.dirOf(world)));

  /** Packs that are part of a world, without those the app makes for its features. */
  private ownPacks = (world: string) => this.packsIn(this.worlds.dirOf(world), new Set(PACK_TYPES.flatMap((type) => [PICTURES_PACK, PLANS_PACK].map((pack) => `${PACK_FOLDER[type]}/${pack}`))));

  private find(id: string): Pack {
    const pack = this.installed().find((p) => samePack(p.id, id));
    if (!pack) throw notFound('This pack is not installed', 'pack_not_found');
    return pack;
  }

  read(): AddonsDto {
    this.bedrock.assertInstalled();
    const shipped = this.shippedIds();
    const links = this.links();
    const dto = ({ dir, rawVersion: _, ...pack }: Pack, world: string | null): PackDto => ({
      ...pack,
      needs: pack.needs.filter((id) => !shipped.has(id)),
      size: folderSize(dir),
      hasIcon: fs.existsSync(path.join(dir, 'pack_icon.png')),
      link: links[pack.id] ?? null,
      world,
    });
    const names = this.worlds.names();
    const ids = (world: string, type: PackType) => {
      const hidden = this.generated(world);
      return readEntries(this.worlds.dirOf(world), type).map((e) => e.pack_id.toLowerCase()).filter((id) => !hidden.includes(id));
    };
    const packs = [
      ...this.installed().map((p) => dto(p, null)),
      ...names.flatMap((world) => this.ownPacks(world).map((p) => dto(p, world))),
    ];
    return {
      packs: packs.sort((a, b) => a.name.localeCompare(b.name)),
      worlds: names.map((world) => ({ world, active: world === this.bedrock.activeWorld(), behavior: ids(world, 'behavior'), resource: ids(world, 'resource'), betaApis: this.betaApis(world) })),
      allowedModules: this.allowedModules(),
      variables: readText(this.configFile('variables.json')) ?? '{}',
    };
  }

  private betaApis(world: string): boolean | null {
    try {
      return experimentOn(readLevel(this.worlds.dirOf(world)), BETA_APIS);
    } catch {
      return null;
    }
  }

  icon(id: string): string {
    const file = path.join(this.find(id).dir, 'pack_icon.png');
    if (!fs.existsSync(file)) throw notFound('This pack has no icon');
    return file;
  }

  // ---- Where packs come from

  private links = () => getSetting(this.db, 'packLinks') ?? {};

  private storeLink(id: string, link: string | null) {
    const { [id]: _, ...others } = this.links();
    setSetting(this.db, 'packLinks', link === null ? others : { ...others, [id]: link });
  }

  /** Remembers the web page of a pack, also when the pack is updated. Returns the pack's name. */
  setLink(id: string, link: string | null): string {
    this.bedrock.assertInstalled();
    const pack = this.find(id);
    this.storeLink(pack.id, link);
    this.publish();
    return pack.name;
  }

  // ---- Which packs a world uses

  setWorldPacks = (world: string, input: WorldPacksInput) =>
    this.worlds.exclusive(async () => {
      this.assertWorld(world);
      const own = [...this.ownPacks(world), ...this.installed()];
      // The page does not know about the packs for features.
      const hidden = this.generated(world);
      const next = PACK_TYPES.map((type): PackEntry[] => {
        const old = readEntries(this.worlds.dirOf(world), type);
        const kept = old.filter((e) => hidden.includes(e.pack_id.toLowerCase()));
        const chosen = input[type].filter((id) => !hidden.includes(id.toLowerCase())).map((id) => {
          const known = old.find((e) => samePack(e.pack_id, id));
          const pack = own.find((p) => p.type === type && samePack(p.id, id));
          if (!known && !pack) throw notFound('This pack is not installed', 'pack_not_found');
          return known ?? { pack_id: pack!.id, version: pack!.rawVersion };
        });
        return [...kept, ...chosen];
      });
      PACK_TYPES.forEach((type, i) => this.writeEntries(world, type, next[i]!));
      this.publish();
    });

  private assertWorld(world: string) {
    if (!this.worlds.names().includes(world)) throw notFound('This world does not exist', 'world_not_found');
  }

  private writeEntries(world: string, type: PackType, entries: PackEntry[]) {
    const dir = this.worlds.dirOf(world);
    if (JSON.stringify(readEntries(dir, type)) === JSON.stringify(entries)) return;
    writeEntries(dir, type, entries);
    if (this.bedrock.openWorld() === world) this.bedrock.needsRestart();
  }

  private worldsUsing = (id: string) =>
    this.worlds.names().filter((world) => PACK_TYPES.some((type) => readEntries(this.worlds.dirOf(world), type).some((e) => samePack(e.pack_id, id))));

  /** Changes files of packs, with the server stopped if it uses one of them. */
  private async changePacks(ids: string[], work: () => Promise<void>, undo: () => Promise<void>) {
    const open = this.bedrock.openWorld();
    if (open !== null && ids.some((id) => this.worldsUsing(id).includes(open))) await this.bedrock.whileStopped(work, undo, 'pack_start_failed');
    else await work();
  }

  // ---- Installing and removing

  /** Takes in an .mcaddon, .mcpack or .zip file; returns the names of its packs. */
  upload(body: Readable, world?: string): Promise<string[]> {
    this.bedrock.assertInstalled();
    if (world) this.assertWorld(world);
    return this.worlds.withWorkDir(async (work) => {
      const packs = await this.unpack(await this.worlds.receive(body, work), work);
      await this.worlds.exclusive(async () => {
        if (world) this.assertWorld(world);
        await this.install(packs, path.join(work, 'old'));
        if (world) {
          for (const { type, id, rawVersion } of packs) {
            const entries = readEntries(this.worlds.dirOf(world), type);
            if (!entries.some((e) => samePack(e.pack_id, id))) this.writeEntries(world, type, [{ pack_id: id, version: rawVersion }, ...entries]);
          }
        }
        this.publish();
      });
      return packs.map((p) => p.name);
    });
  }

  private async unpack(archive: string, work: string): Promise<Pack[]> {
    const packs: Pack[] = [];
    let unsupported = false;
    let budget = this.config.maxUploadBytes * 4;
    const search = async (dir: string, depth: number, nesting: number): Promise<void> => {
      if (fs.existsSync(path.join(dir, 'manifest.json'))) {
        const pack = readPack(dir);
        if (pack === 'unsupported') unsupported = true;
        else if (pack) packs.push(pack);
        else throw new Error('A manifest.json can not be used');
        return;
      }
      if (depth > 4) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) await search(full, depth + 1, nesting);
        // An .mcaddon can hold .mcpack files.
        else if (nesting < 2 && /\.(mcpack|mcaddon|zip)$/i.test(entry.name)) await open(full, nesting + 1);
      }
    };
    const open = async (file: string, nesting: number) => {
      const dir = path.join(work, 'packs', randomUUID());
      fs.mkdirSync(dir, { recursive: true });
      await extractZip(file, dir, { maxBytes: budget, maxEntries: 200_000 });
      budget -= folderSize(dir);
      await search(dir, 0, nesting);
    };
    try {
      await open(archive, 0);
    } catch (err) {
      if (err instanceof HttpError || (err as NodeJS.ErrnoException).code === 'ENOSPC') throw err;
      throw badRequest('This is not an add-on, or it is damaged', 'addon_invalid');
    }
    if (!packs.length) throw unsupported ? badRequest('Only behavior and resource packs work on a server', 'addon_unsupported') : badRequest('The file contains no packs', 'addon_invalid');
    if (new Set(packs.map((p) => p.id)).size < packs.length || packs.some((p) => this.shippedIds().has(p.id))) throw badRequest('The packs have ids that are taken', 'addon_invalid');
    return packs;
  }

  /** Must run inside `exclusive`. A pack with the same id is replaced, also in the worlds that use it. */
  private async install(packs: Pack[], old: string) {
    const undos: (() => void)[] = [];
    const undo = async () => {
      for (const step of undos.reverse()) step();
    };
    const work = async () => {
      const before = this.installed();
      fs.mkdirSync(old, { recursive: true });
      try {
        for (const pack of packs) {
          for (const { dir } of before.filter((p) => p.id === pack.id)) {
            const away = path.join(old, randomUUID());
            fs.renameSync(dir, away);
            undos.push(() => fs.renameSync(away, dir));
          }
          const slug = pack.name.replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'pack';
          const target = path.join(this.config.serverDir, PACK_FOLDER[pack.type], `${slug}_${pack.id.slice(0, 8)}`);
          fs.mkdirSync(path.dirname(target), { recursive: true });
          if (fs.existsSync(target)) throw conflict(`The folder ${path.basename(target)} exists already`);
          fs.renameSync(pack.dir, target);
          undos.push(() => fs.rmSync(target, { recursive: true, force: true, maxRetries: 5 }));
          // Worlds name the exact version, and would go without the pack otherwise.
          for (const world of this.worldsUsing(pack.id)) {
            const entries = readEntries(this.worlds.dirOf(world), pack.type);
            this.writeEntries(world, pack.type, entries.map((e) => (samePack(e.pack_id, pack.id) ? { ...e, version: pack.rawVersion } : e)));
            undos.push(() => writeEntries(this.worlds.dirOf(world), pack.type, entries));
          }
        }
      } catch (err) {
        await undo();
        throw err;
      }
    };
    await this.changePacks(packs.map((p) => p.id), work, undo);
  }

  remove = (id: string) =>
    this.worlds.exclusive(async () => {
      const pack = this.find(id);
      await this.worlds.withWorkDir(async (work) => {
        const away = path.join(work, 'pack');
        const before = new Map(this.worldsUsing(id).map((world) => [world, readEntries(this.worlds.dirOf(world), pack.type)]));
        await this.changePacks(
          [id],
          async () => {
            fs.renameSync(pack.dir, away);
            for (const [world, entries] of before) this.writeEntries(world, pack.type, entries.filter((e) => !samePack(e.pack_id, id)));
          },
          async () => {
            fs.renameSync(away, pack.dir);
            for (const [world, entries] of before) this.writeEntries(world, pack.type, entries);
          },
        );
      });
      this.storeLink(pack.id, null);
      this.publish();
      return pack.name;
    });

  // ---- Scripts

  private modulesFile(): Record<string, unknown> {
    const file = this.configFile('permissions.json');
    const content = readText(file);
    if (content === null) return {};
    try {
      const value = JSON.parse(content) as unknown;
      if (isObject(value)) return value;
    } catch {
      // Below.
    }
    throw conflict('config/default/permissions.json is damaged; please correct it by hand', 'file_damaged', { params: { file: 'config/default/permissions.json' } });
  }

  private allowedModules(): string[] {
    const { allowed_modules: allowed } = this.modulesFile();
    return Array.isArray(allowed) ? allowed.filter((m): m is string => typeof m === 'string') : [];
  }

  saveScriptConfig = ({ allowedModules, variables }: ScriptConfigInput) =>
    this.worlds.exclusive(async () => {
      this.bedrock.assertInstalled();
      let values: unknown;
      try {
        values = JSON.parse(variables.trim() || '{}');
      } catch {
        // Below.
      }
      if (!isObject(values)) throw badRequest('Variables are a JSON object', 'variables_format');
      const file = { ...this.modulesFile(), allowed_modules: [...new Set(allowedModules)] };
      writeFileAtomic(this.configFile('permissions.json'), `${JSON.stringify(file, null, 2)}\n`);
      writeFileAtomic(this.configFile('variables.json'), `${JSON.stringify(values, null, 2)}\n`);
      this.bedrock.needsRestart();
      this.publish();
    });
}
