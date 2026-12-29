import zlib from 'node:zlib';
import { PLAN_MAX_SIZE, PLAN_MAX_VOLUME, type PlanDto } from '@bedrock/shared';
import { badRequest } from '../../lib/errors';
import { isObject, readNbtValues, type NbtObject, type NbtValue } from '../../lib/nbt-values';
import { fromJava, legacyBlocks, parseJava, type Block, type JavaBlock } from './blocks';

/** Any position that the plan says nothing about, and one that has to be empty. */
export const VOID = 0;
export const AIR = 1;
/** `cells` counts from here into `palette`. */
export const FIRST = 2;

/** A build, no matter which file it came from. */
export interface Structure {
  format: PlanDto['format'];
  /** x, y, z */
  size: [number, number, number];
  palette: Block[];
  /** At x + z * size x + y * size x * size z. */
  cells: Uint16Array;
  /** Names of Java blocks without a translation → how many. */
  untranslated: Map<string, number>;
}

const MAX_UNPACKED = 128 * 1024 * 1024;
/** Parts of the technique of other blocks, or invisible: nobody can place them. */
const NOTHING = /^(structure_void|moving_block|(sticky_)?piston_arm_collision|light_block.*|bubble_column|unknown)$/;

const invalid = () => badRequest('This is not a structure of Minecraft (.mcstructure, .litematic, .schem or .schematic)', 'plan_invalid');
const tooLarge = () => badRequest(`A plan has at most ${PLAN_MAX_SIZE.join(' x ')} blocks`, 'plan_too_large');

/** Builds the palette of a structure: the same block gets the same number. */
function paletteBuilder() {
  const palette: Block[] = [];
  const known = new Map<string, number>();
  const add = (block: Block): number => {
    if (block.name === 'air') return AIR;
    if (NOTHING.test(block.name)) return VOID;
    const states = Object.fromEntries(Object.entries(block.states).sort(([a], [b]) => (a < b ? -1 : 1)));
    const key = block.name + JSON.stringify(states);
    let index = known.get(key);
    if (index === undefined) {
      index = palette.push({ name: block.name, states }) - 1 + FIRST;
      if (index > 0xffff) throw tooLarge();
      known.set(key, index);
    }
    return index;
  };
  return { palette, add };
}

/** Checks a size before memory is reserved for it. */
function cellsFor(size: number[]): Uint16Array {
  if (size.length !== 3 || size.some((n) => !Number.isInteger(n) || n < 1)) throw invalid();
  const volume = size[0]! * size[1]! * size[2]!;
  if (size.some((n, i) => n > PLAN_MAX_SIZE[i]!) || volume > PLAN_MAX_VOLUME) throw tooLarge();
  return new Uint16Array(volume);
}

const object = (value: NbtValue | undefined): NbtObject => {
  if (!isObject(value)) throw invalid();
  return value;
};
const list = (value: NbtValue | undefined): NbtValue[] => {
  if (!Array.isArray(value)) throw invalid();
  return value;
};
const number = (value: NbtValue | undefined): number => {
  if (typeof value !== 'number') throw invalid();
  return value;
};

function readBedrock(data: Buffer): Structure {
  const root = readNbtValues(data, 'little');
  if (!(root.size instanceof Int32Array)) throw invalid();
  const size = [...root.size] as Structure['size'];
  const cells = cellsFor(size);
  // Version 2 can have this part packed.
  const inner = Buffer.isBuffer(root.structure) ? readNbtValues(zlib.inflateSync(root.structure, { maxOutputLength: MAX_UNPACKED }), 'little') : object(root.structure);
  const all = inner.block_indices;
  // Two layers (the second is water in blocks), one after the other or as a list.
  const indices = all instanceof Int32Array ? all : Array.isArray(all) ? all[0] : undefined;
  if (!(indices instanceof Int32Array) || indices.length < cells.length) throw invalid();
  const { palette, add } = paletteBuilder();
  const names = list(object(object(inner.palette).default).block_palette).map((entry) => {
    const { name, states } = object(entry);
    if (typeof name !== 'string') throw invalid();
    const values = isObject(states) ? Object.entries(states).filter((e): e is [string, boolean | number | string] => typeof e[1] !== 'object') : [];
    return add({ name: name.replace(/^minecraft:/, ''), states: Object.fromEntries(values) });
  });
  const [sx, sy, sz] = size;
  let i = 0;
  for (let x = 0; x < sx; x++) for (let y = 0; y < sy; y++) for (let z = 0; z < sz; z++) cells[x + z * sx + y * sx * sz] = names[indices[i++]!] ?? VOID;
  return { format: 'mcstructure', size, palette, cells, untranslated: new Map() };
}

function readLitematic(root: NbtObject): Structure {
  const regions = Object.values(object(root.Regions)).map((value) => {
    const region = object(value);
    const [at, extent] = [object(region.Position), object(region.Size)];
    const axes = (['x', 'y', 'z'] as const).map((axis) => {
      const length = number(extent[axis]);
      // A negative size counts from the position backwards.
      return { from: number(at[axis]) + (length < 0 ? length + 1 : 0), length: Math.abs(length) };
    });
    return { region, axes };
  });
  if (!regions.length) throw invalid();
  const min = [0, 1, 2].map((i) => Math.min(...regions.map((r) => r.axes[i]!.from)));
  const size = [0, 1, 2].map((i) => Math.max(...regions.map((r) => r.axes[i]!.from + r.axes[i]!.length)) - min[i]!) as Structure['size'];
  const cells = cellsFor(size);
  const { palette, add } = paletteBuilder();
  const untranslated = new Map<string, number>();
  for (const { region, axes } of regions) {
    const names: (string | null)[] = [];
    const numbers = list(region.BlockStatePalette).map((entry, i) => {
      const { Name: name, Properties: properties } = object(entry);
      if (typeof name !== 'string') throw invalid();
      const values = isObject(properties) ? Object.fromEntries(Object.entries(properties).filter((e): e is [string, string] => typeof e[1] === 'string')) : {};
      const block = fromJava(name, values);
      names[i] = block ? null : name;
      return add(block ?? { name: `java:${name.replace(/^minecraft:/, '')}`, states: {} });
    });
    const states = region.BlockStates;
    const [lx, ly, lz] = axes.map((a) => a.length) as [number, number, number];
    const bits = Math.max(2, Math.ceil(Math.log2(numbers.length)));
    if (!Buffer.isBuffer(states) || !numbers.length || states.length * 8 < lx * ly * lz * bits) throw invalid();
    // The numbers (at most 16 bits) follow each other without gaps, also across the borders of the 64-bit values.
    const words = states.length / 4;
    const word = (i: number) => (i < words ? states.readUInt32BE((i ^ 1) * 4) : 0);
    const [ox, oy, oz] = axes.map((a, i) => a.from - min[i]!) as [number, number, number];
    let bit = 0;
    for (let y = 0; y < ly; y++) {
      for (let z = 0; z < lz; z++) {
        for (let x = 0; x < lx; x++, bit += bits) {
          const [at, shift] = [Math.floor(bit / 32), bit % 32];
          const value = Math.floor((word(at) + (word(at + 1) % 65536) * 2 ** 32) / 2 ** shift) % 2 ** bits;
          const index = numbers[value];
          if (index === undefined) throw invalid();
          const name = names[value];
          if (name) untranslated.set(name, (untranslated.get(name) ?? 0) + 1);
          // Where regions overlap, blocks count more than air.
          const cell = x + ox + (z + oz) * size[0] + (y + oy) * size[0] * size[2];
          if (index >= FIRST || cells[cell] === VOID) cells[cell] = index;
        }
      }
    }
  }
  return { format: 'litematic', size, palette, cells, untranslated };
}

/** Width, height and length of WorldEdit's files: numbers without a sign. */
const sizeOf = (root: NbtObject) => [root.Width, root.Height, root.Length].map((n) => number(n) & 0xffff) as Structure['size'];

/** Collects blocks of Java that are named one by one. */
function javaBuilder() {
  const { palette, add } = paletteBuilder();
  const untranslated = new Map<string, number>();
  /** Returns what to call for each block of this kind. */
  const kind = ({ name, properties }: JavaBlock) => {
    const block = fromJava(name, properties);
    const index = add(block ?? { name: `java:${name.replace(/^minecraft:/, '')}`, states: {} });
    return () => {
      if (!block) untranslated.set(name, (untranslated.get(name) ?? 0) + 1);
      return index;
    };
  };
  return { palette, untranslated, kind };
}

/** WorldEdit since Java 1.13 (Sponge, versions 1 to 3). */
function readSchem(root: NbtObject): Structure {
  const size = sizeOf(root);
  const cells = cellsFor(size);
  // Version 3 has the blocks in a part of their own.
  const blocks = isObject(root.Blocks) ? root.Blocks : root;
  const data = blocks.Data ?? blocks.BlockData;
  if (!Buffer.isBuffer(data)) throw invalid();
  const { palette, untranslated, kind } = javaBuilder();
  const kinds = new Map(Object.entries(object(blocks.Palette)).map(([text, value]) => [number(value), kind(parseJava(text))]));
  let at = 0;
  for (let i = 0; i < cells.length; i++) {
    // Seven bits per byte, the lowest first. The highest bit says that more follow.
    let value = 0;
    for (let shift = 0; ; shift += 7) {
      const byte = data[at++];
      if (byte === undefined || shift > 28) throw invalid();
      value |= (byte & 127) << shift;
      if (byte < 128) break;
    }
    const block = kinds.get(value);
    if (!block) throw invalid();
    cells[i] = block();
  }
  return { format: 'schem', size, palette, cells, untranslated };
}

/** MCEdit and WorldEdit until Java 1.12: blocks are numbers. */
function readSchematic(root: NbtObject): Structure {
  const size = sizeOf(root);
  const cells = cellsFor(size);
  const { Blocks: ids, Data: data, AddBlocks: more } = root;
  if (!Buffer.isBuffer(ids) || !Buffer.isBuffer(data) || ids.length < cells.length || data.length < cells.length) throw invalid();
  const known = legacyBlocks();
  const numberAt = (i: number) => {
    // Ids above 255 have four more bits, two blocks per byte.
    const high = Buffer.isBuffer(more) ? ((more[i >> 1] ?? 0) >> (i % 2 ? 4 : 0)) & 15 : 0;
    return ((high << 8) | ids[i]!) * 16 + (data[i]! & 15);
  };
  const { palette, untranslated, kind } = javaBuilder();
  const kinds = new Map<string, () => number>();
  const layer = size[0] * size[2];
  for (let i = 0; i < cells.length; i++) {
    const value = numberAt(i);
    let block = known[value];
    let key = String(value);
    const { half } = block?.properties ?? {};
    if (block && (half === 'lower' || half === 'upper')) {
      // Doors and tall plants: each half only knows a part.
      const other = half === 'lower' ? i + layer : i - layer;
      const partner = other >= 0 && other < cells.length ? numberAt(other) : -1;
      const { properties: rest } = known[partner] ?? {};
      if (partner >> 4 === value >> 4 && rest && rest.half !== half) {
        const [lower, upper] = half === 'lower' ? [block, known[partner]!] : [known[partner]!, block];
        key += `,${partner}`;
        const { hinge, powered } = upper.properties;
        block = { name: lower.name, properties: { ...lower.properties, ...(hinge && powered ? { hinge, powered } : {}), half } };
      }
    }
    let one = kinds.get(key);
    if (!one) kinds.set(key, (one = kind(block ?? { name: `block_${value >> 4}:${value & 15}`, properties: {} })));
    cells[i] = one();
  }
  return { format: 'schematic', size, palette, cells, untranslated };
}

function readJava(data: Buffer): Structure {
  const file = readNbtValues(zlib.gunzipSync(data, { maxOutputLength: MAX_UNPACKED }), 'big');
  if (file.Regions) return readLitematic(file);
  const root = isObject(file.Schematic) ? file.Schematic : file;
  return Buffer.isBuffer(root.Blocks) ? readSchematic(root) : readSchem(root);
}

/** Reads a build. The kind of file is known by its content. */
export function readStructure(data: Buffer): Structure {
  try {
    return data[0] === 0x1f && data[1] === 0x8b ? readJava(data) : readBedrock(data);
  } catch (err) {
    // Anything but our own errors: damaged, or something else.
    if (err instanceof Error && 'statusCode' in err) throw err;
    throw invalid();
  }
}
