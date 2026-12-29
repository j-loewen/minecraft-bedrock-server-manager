import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PACK_TYPES, type PackType } from '@bedrock/shared';
import { readText } from '../lib/files';
import { PACK_FOLDER, readEntries, samePack, writeEntries, type PackEntry } from './world-packs';

/** In a generated behavior pack: what it was made from. */
const STAMP = 'made-from.txt';

export const packJson = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
const remove = (target: string) => fs.rmSync(target, { recursive: true, force: true, maxRetries: 5 });

/** An id that is always the same for the same pack. */
const derivedId = (seed: string) =>
  createHash('sha256').update(seed).digest('hex').replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12}).*$/, '$1-$2-5$3-8$4-$5');

/** Minecraft ignores packs with a part of the version above 65535, so the time of day is counted in steps of two seconds. */
const STEPS = 43_200;

/** The time as a pack version. Devices only fetch a pack again when its version is new to them. */
function newVersion(before: unknown): number[] {
  const [, day = 0, step = 0] = Array.isArray(before) ? before.map(Number) : [];
  const next = step < STEPS ? day * STEPS + step + 1 : 0;
  const at = Math.max(Math.floor(Date.now() / 2000), next || 0);
  return [1, Math.floor(at / STEPS), at % STEPS];
}

/** Hash of everything in a folder with the fixed parts of packs. */
export function hashFolder(dir: string, generator: number): string {
  const hash = createHash('sha256').update(String(generator));
  for (const file of (fs.readdirSync(dir, { recursive: true }) as string[]).sort()) {
    const full = path.join(dir, file);
    if (fs.statSync(full).isFile()) hash.update(file.replaceAll('\\', '/')).update(fs.readFileSync(full));
  }
  return hash.digest('hex');
}

/** What a feature puts into the packs of a world. */
export interface PackSource {
  /** Folder of the packs, in the world's behavior_packs and resource_packs. */
  folder: string;
  /** The packs' name in the game. */
  name: string;
  /** Version of @minecraft/server that the script uses. */
  scriptApi: string;
  on: boolean;
  ids: Record<PackType, string>;
  /** The fixed parts: a folder with "behavior" and "resource". */
  template: string;
  /** Changes when the packs have to be made again. */
  wanted: string;
  /** Adds the rest to a copy of the fixed parts. */
  write: (behavior: string, resource: string) => void;
}

/** Brings the packs of a feature in line with what they are made from. No server may use the world. */
export function syncPacks(worldDir: string, dataDir: string, source: PackSource) {
  const dirOf = (type: PackType) => path.join(worldDir, PACK_FOLDER[type], source.folder);
  const builtVersion = (): unknown => {
    try {
      return (JSON.parse(readText(path.join(dirOf('behavior'), 'manifest.json')) ?? '') as { header: { version: unknown } }).header.version;
    } catch {
      return undefined;
    }
  };
  let version: unknown;
  if (source.on) {
    const complete = PACK_TYPES.every((type) => fs.existsSync(path.join(dirOf(type), 'manifest.json')));
    if (!complete || readText(path.join(dirOf('behavior'), STAMP)) !== source.wanted) build(dirOf, dataDir, source, newVersion(builtVersion()));
    version = builtVersion();
  }
  for (const type of PACK_TYPES) {
    const id = source.ids[type];
    const before = readEntries(worldDir, type);
    const others = before.filter((e) => !samePack(e.pack_id, id));
    const known = before.find((e) => samePack(e.pack_id, id));
    let next: PackEntry[] = others;
    // It keeps its place, or two features would take turns at being the first.
    if (source.on) next = known ? before.map((e) => (samePack(e.pack_id, id) ? { pack_id: id, version } : e)) : [{ pack_id: id, version }, ...others];
    if (JSON.stringify(before) !== JSON.stringify(next)) writeEntries(worldDir, type, next);
  }
}

// The version of server-ui decides which servers can run the scripts: 2.4.0 needs Minecraft 1.26.70.
function build(dirOf: (type: PackType) => string, dataDir: string, { name, scriptApi, ids, template, wanted, write }: PackSource, version: number[]) {
  const work = path.join(dataDir, '.work', randomUUID());
  const manifest = (id: string, modules: Record<string, unknown>[], dependencies: Record<string, unknown>[]) =>
    packJson({
      format_version: 2,
      header: { name, description: 'Made by Minecraft Bedrock Server Manager', uuid: id, version, min_engine_version: [1, 21, 90] },
      modules: modules.map((m) => ({ ...m, uuid: derivedId(`${id}/${String(m.type)}`), version })),
      dependencies,
    });
  try {
    fs.cpSync(template, work, { recursive: true });
    const [behavior, resource] = [path.join(work, 'behavior'), path.join(work, 'resource')];
    fs.writeFileSync(
      path.join(behavior, 'manifest.json'),
      manifest(
        ids.behavior,
        [{ type: 'data' }, { type: 'script', language: 'javascript', entry: 'scripts/main.js' }],
        [{ uuid: ids.resource, version }, { module_name: '@minecraft/server', version: scriptApi }, { module_name: '@minecraft/server-ui', version: '2.4.0' }],
      ),
    );
    fs.writeFileSync(path.join(resource, 'manifest.json'), manifest(ids.resource, [{ type: 'resources' }], []));
    write(behavior, resource);
    fs.writeFileSync(path.join(behavior, STAMP), wanted);
    // The behavior pack has the stamp: gone first and back last, so half a change is made again.
    for (const type of PACK_TYPES) remove(dirOf(type));
    for (const type of ['resource', 'behavior'] as const) {
      fs.mkdirSync(path.dirname(dirOf(type)), { recursive: true });
      fs.renameSync(path.join(work, type), dirOf(type));
    }
  } finally {
    remove(work);
  }
}
