import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

/** A block as Bedrock names it, without "minecraft:". */
export interface Block {
  name: string;
  states: Record<string, boolean | number | string>;
}
/** The lowest and the highest corner, in blocks. */
export type Box = [number, number, number, number, number, number];

/** Made by dev/make-block-table.mjs. */
interface Table {
  java: Record<string, [first: number, normal: number, properties: [string, string[]][]]>;
  map: number[];
  bedrock: [string, Block['states'], number][];
  shapes: Box[][];
}

const here = path.dirname(fileURLToPath(import.meta.url));

/** The folder "features/structures" of the server: next to the bundle, or at the package root in dev. */
export function plansDir(): string {
  const candidates = [path.join(here, 'features/structures'), path.resolve(here, '../../../features/structures')];
  const found = candidates.find((dir) => fs.existsSync(path.join(dir, 'blocks.json.gz')));
  if (!found) throw new Error(`Files for building plans not found (looked in ${candidates.join(', ')})`);
  return found;
}

let legacy: JavaBlock[] | undefined;
/** Until Java 1.12, blocks were numbers: id * 16 + data. Made by dev/LegacyBlocks.java. */
export function legacyBlocks(): JavaBlock[] {
  legacy ??= (JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(plansDir(), 'legacy-blocks.json.gz'))).toString()) as string[]).map(parseJava);
  return legacy;
}

export interface JavaBlock {
  name: string;
  properties: Record<string, string>;
}
/** "minecraft:oak_log[axis=x]" */
export function parseJava(text: string): JavaBlock {
  const [name = '', rest = ''] = text.split('[');
  const pairs = rest.replace(']', '').split(',').filter(Boolean).map((pair) => pair.split('='));
  return { name, properties: Object.fromEntries(pairs.map(([key = '', value = '']) => [key, value])) };
}

let loaded: (Table & { byName: Map<string, number[]> }) | undefined;
function table() {
  if (!loaded) {
    const data = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(plansDir(), 'blocks.json.gz'))).toString()) as Table;
    const byName = new Map<string, number[]>();
    data.bedrock.forEach(([name], i) => byName.set(name, [...(byName.get(name) ?? []), i]));
    loaded = { ...data, byName };
  }
  return loaded;
}

/** Names that Java gave to blocks later; files keep the old ones. */
const RENAMED: Record<string, string> = { grass: 'short_grass', grass_path: 'dirt_path', sign: 'oak_sign', wall_sign: 'oak_wall_sign', chain: 'iron_chain' };

/** null: this version doesn't know the block. Properties that are missing or new count as normal. */
export function fromJava(fullName: string, properties: Record<string, string>): Block | null {
  const { java, map, bedrock } = table();
  let name = fullName.replace(/^minecraft:/, '');
  if (!Object.hasOwn(java, name)) name = RENAMED[name] ?? '';
  // Until 1.17, a cauldron with water was a cauldron with a level.
  if (name === 'cauldron' && Number(properties.level) > 0) name = 'water_cauldron';
  if (!Object.hasOwn(java, name)) return null;
  const [first, normal, order] = java[name]!;
  let rest = normal - first;
  const defaults = [...order].reverse().map(([, values]) => {
    const i = rest % values.length;
    rest = (rest - i) / values.length;
    return i;
  }).reverse();
  const id = order.reduce((sum, [key, values], i) => {
    const given = values.indexOf(properties[key] ?? '');
    return sum * values.length + (given < 0 ? defaults[i]! : given);
  }, 0);
  const [to, states] = bedrock[map[first + id]!]!;
  return { name: to, states };
}

/** Block boxes; undefined: not a block of Minecraft. Unknown states count as the most similar known ones. */
export function shapeOf({ name, states }: Block): Box[] | undefined {
  const { bedrock, byName, shapes } = table();
  let best = -1;
  let shape: Box[] | undefined;
  for (const i of byName.get(name) ?? []) {
    const [, known, index] = bedrock[i]!;
    const same = Object.entries(known).filter(([key, value]) => states[key] === value).length;
    if (same > best) [best, shape] = [same, shapes[index]];
  }
  return shape;
}
