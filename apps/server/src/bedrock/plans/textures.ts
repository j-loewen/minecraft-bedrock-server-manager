import fs from 'node:fs';
import path from 'node:path';
import type { AppConfig } from '../../config';
import { HttpError } from '../../lib/errors';
import { writeFileAtomic } from '../../lib/files';
import { parseLooseJson } from '../../lib/json';
import { decodePng, decodeTga, type Pixels } from '../../lib/pixels';
import type { Block } from './blocks';

export type Side = 'north' | 'south' | 'east' | 'west' | 'up' | 'down';
export type Picture = Side | 'extra';
/**
 * Texture of each side: its path without extension, with an "@r" for each time it is turned by 90 degrees. '' = none known.
 * Some blocks have parts with the texture of another block: `extra`.
 */
export type Sides = Record<Side, string> & { extra?: string };
export const tilesOf = (sides: Sides): string[] => Object.values(sides);

/** Mojang's own examples of resource packs, in the version the texts here were checked with. */
const SAMPLES = 'https://raw.githubusercontent.com/Mojang/bedrock-samples/v1.26.70.3/resource_pack';
/** Tiles are this large, whatever the texture is. */
export const TILE = 16;

const HORIZONTAL = ['south', 'west', 'north', 'east'] as const;
const OPPOSITE: Record<Side, Side> = { north: 'south', south: 'north', east: 'west', west: 'east', up: 'down', down: 'up' };
/** Values of `facing_direction` and of `direction`. */
const FACING: Side[] = ['down', 'up', 'north', 'south', 'west', 'east'];
/** Blocks with another name in the list of textures. */
const ALIAS: Record<string, string> = { grass_block: 'grass', sea_lantern: 'seaLantern', iron_chain: 'chain', trip_wire: 'tripWire' };
const DOORS = ['wooden', 'spruce', 'birch', 'jungle', 'acacia', 'dark_oak', 'iron'];
/** Textures without colour, which the game gives them depending on the biome. */
const TINTS: [RegExp, [number, number, number]][] = [
  [/water(?!lily)/, [0.27, 0.45, 0.95]],
  [/redstone_dust/, [0.9, 0.1, 0.05]],
  [/leaves|grass|fern|vine|lily|stem|bush/, [0.45, 0.74, 0.3]],
];

type Names = Record<string, { textures?: string | Record<string, string>; carried_textures?: string | Record<string, string> }>;
type Paths = Record<string, { textures?: unknown }>;

/** Which way a block looks; undefined: it has no front. */
function facingOf({ name, states }: Block): Side | undefined {
  const named = states['minecraft:cardinal_direction'] ?? states['minecraft:facing_direction'] ?? states['minecraft:block_face'];
  if (typeof named === 'string' && Object.hasOwn(OPPOSITE, named)) return named as Side;
  if (typeof states.facing_direction === 'number') {
    const side = FACING[states.facing_direction];
    // Pistons say where they come from.
    return side && /piston$/.test(name) && !['up', 'down'].includes(side) ? OPPOSITE[side] : side;
  }
  return typeof states.direction === 'number' ? HORIZONTAL[states.direction] : undefined;
}

/** The textures of a block as it stands in the world. */
export function sidesOf(block: Block, names: Names, paths: Paths): Sides {
  const { name, states } = block;
  const own = names[ALIAS[name] ?? name];
  const given = (name === 'grass_block' ? own?.carried_textures : own?.textures) ?? {};
  const key = (side: Side) => (typeof given === 'string' ? given : (given[side] ?? given.side ?? given.up ?? ''));
  const upper = states.upper_block_bit === true;

  const pathOf = (textureName: string): string => {
    let entry = Object.hasOwn(paths, textureName) ? paths[textureName]?.textures : undefined;
    if (Array.isArray(entry)) {
      let i = 0;
      if (/_door$/.test(name)) i = Math.max(0, DOORS.indexOf(name.replace(/_door$/, '')));
      else if (typeof states.growth === 'number') i = Math.min(entry.length - 1, Math.floor((states.growth * entry.length) / 8));
      else if (/^(nether_wart|cocoa)$/.test(name)) i = Number(states.age ?? 0);
      else if (/^(pointed_dripstone|sulfur_spike)$/.test(name)) i = states.hanging === true ? 0 : 1;
      else if (name === 'mangrove_propagule') i = states.hanging === true ? 1 : 0;
      entry = entry[i] ?? entry[0];
    }
    if (typeof entry === 'object' && entry !== null && 'path' in entry) entry = entry.path;
    // It becomes an address and a file name.
    return typeof entry === 'string' && /^textures\/[\w/-]+$/.test(entry) ? entry : '';
  };
  const all = (textureName: string): Sides => {
    const p = pathOf(textureName);
    return { north: p, south: p, east: p, west: p, up: p, down: p };
  };
  const turned = (p: string, times = 1) => p && p + '@r'.repeat(times);
  const other = (blockName: string) => {
    const { textures } = names[blockName] ?? {};
    return pathOf(typeof textures === 'string' ? textures : (textures?.side ?? ''));
  };

  if (/_door$/.test(name)) return all(upper ? key('south') : key('down'));
  // Tall plants: the two halves are the upper and the lower side.
  if (typeof given === 'object' && states.upper_block_bit !== undefined) return all(upper ? key('up') : key('down'));
  if (/rail$/.test(name)) {
    const direction = Number(states.rail_direction ?? 0);
    const flat = pathOf(direction > 5 || states.rail_data_bit === true ? key('up') : key('south'));
    // Curves: the texture shows the one from south to east, the next ones follow clockwise.
    const up = direction > 5 ? turned(flat, direction - 6) : [1, 2, 3].includes(direction) ? turned(flat) : flat;
    return { ...all(key('south')), up };
  }

  const plain = Object.fromEntries((Object.keys(OPPOSITE) as Side[]).map((side) => [side, pathOf(key(side))])) as Sides;
  // Seen from the south.
  const clockwise = HORIZONTAL.indexOf(facingOf(block) as (typeof HORIZONTAL)[number]);
  if (/_(repeater|comparator)$/.test(name)) return { ...plain, up: turned(plain.up, Math.max(0, clockwise)), extra: other(name.startsWith('un') ? 'unlit_redstone_torch' : 'redstone_torch') };
  if (/candle_cake$/.test(name)) return { ...plain, extra: other(name.replace(/_cake$/, '')) };
  if (/^(pointed_dripstone|sulfur_spike)$/.test(name)) {
    const part = ({ tip: 'north', frustum: 'down', middle: 'south', merge: 'west' } as const)[String(states.dripstone_thickness) as 'tip'];
    return all(key(part ?? 'east'));
  }
  if (name === 'sweet_berry_bush') return all(key((['down', 'up', 'north'] as const)[Number(states.growth ?? 0)] ?? 'south'));
  // Parts of these are made for them, see parts.ts.
  if (/(^|_)chain$|^(lectern|bell|grindstone|stonecutter_block|lever|tripwire_hook)$/.test(name)) return plain;
  const axis = states.pillar_axis;
  if (axis === 'x') return { east: plain.up, west: plain.down, north: turned(plain.north), south: turned(plain.north), up: turned(plain.north), down: turned(plain.north) };
  if (axis === 'z') return { north: plain.up, south: plain.down, east: turned(plain.north), west: turned(plain.north), up: plain.north, down: plain.north };

  const facing = facingOf(block);
  if (!facing || typeof given === 'string') return plain;
  if (/piston$/.test(name)) {
    if (facing === 'up') return plain;
    const side = ['up', 'down'].includes(facing) ? plain.north : turned(plain.north);
    return { north: side, south: side, east: side, west: side, up: side, down: side, [facing]: plain.up, [OPPOSITE[facing]]: plain.down };
  }
  // The list shows blocks as items; their front is where the name of the texture says so.
  const front = HORIZONTAL.find((side) => /front_horizontal|front(?!_vertical)|_face$|barrel_top|(observer|crafter)_north/.test(key(side)));
  if (front) {
    const back = OPPOSITE[front];
    const side = HORIZONTAL.find((s) => s !== front && s !== back && !/front/.test(key(s))) ?? back;
    if (facing === 'up' || facing === 'down') return { ...all(key(side)), [facing]: plain[front], [OPPOSITE[facing]]: plain[back] };
    return { ...all(key(side)), up: plain.up, down: plain.down, [facing]: plain[front], [OPPOSITE[facing]]: plain[back] };
  }
  return facing === 'east' || facing === 'west' ? { ...plain, up: turned(plain.up) } : plain;
}

/** Scales a texture to one tile and gives it a colour if the game would do that. */
function toTile({ width, height, rgba }: Pixels, name: string): Pixels {
  // Moving textures have their pictures one below the other.
  const side = Math.min(width, height);
  const out = Buffer.alloc(TILE * TILE * 4);
  let grey = true;
  for (let y = 0; y < TILE; y++) {
    for (let x = 0; x < TILE; x++) {
      const from = (Math.floor((y * side) / TILE) * width + Math.floor((x * side) / TILE)) * 4;
      rgba.copy(out, (y * TILE + x) * 4, from, from + 4);
      const [r, g, b, a] = [rgba[from]!, rgba[from + 1]!, rgba[from + 2]!, rgba[from + 3]!];
      if (a && Math.max(r, g, b) - Math.min(r, g, b) > 12) grey = false;
    }
  }
  const tint = grey && TINTS.find(([pattern]) => pattern.test(name))?.[1];
  if (tint) for (let i = 0; i < out.length; i++) if (i % 4 < 3) out[i] = Math.round(out[i]! * tint[i % 4]!);
  return { width: TILE, height: TILE, rgba: out };
}

/** Turned by 90 degrees. */
function turn({ width, height, rgba }: Pixels): Pixels {
  const out = Buffer.alloc(rgba.length);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rgba.copy(out, (x * width + (width - 1 - y)) * 4, (y * width + x) * 4, (y * width + x) * 4 + 4);
  return { width, height, rgba: out };
}

/**
 * The textures of Minecraft's blocks. They belong to Mojang, so they are not part of this app:
 * the ones a plan needs are fetched from Mojang's examples and kept in the data folder.
 */
export class BlockTextures {
  private lists: Promise<{ names: Names; paths: Paths }> | undefined;

  constructor(private config: AppConfig) {}

  private async fetch(file: string): Promise<Buffer | null> {
    const source = this.config.texturesUrl ?? SAMPLES;
    // Only for tests and development.
    if (!/^https?:/.test(source)) return fs.promises.readFile(path.join(source, file)).catch(() => null);
    const kept = path.join(this.config.dataDir, 'textures', path.basename(path.dirname(source)), file);
    const own = await fs.promises.readFile(kept).catch(() => null);
    if (own) return own;
    try {
      const res = await fetch(`${source}/${file}`, { signal: AbortSignal.timeout(20_000) });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = Buffer.from(await res.arrayBuffer());
      writeFileAtomic(kept, data);
      return data;
    } catch (err) {
      throw this.failed(err);
    }
  }

  private failed = (err: unknown) => new HttpError(502, 'textures_failed', `The textures of the blocks could not be fetched: ${err instanceof Error ? err.message : String(err)}`);

  private load() {
    this.lists ??= (async () => {
      const [names, paths] = await Promise.all(
        ['blocks.json', 'textures/terrain_texture.json'].map(async (file) => {
          const data = await this.fetch(file);
          if (!data) throw this.failed(`${file} is missing`);
          return parseLooseJson(data.toString()) as object;
        }),
      );
      return { names: names as Names, paths: ((paths as { texture_data?: Paths }).texture_data ?? {}) };
    })().catch((err: unknown) => {
      // Next time it may work.
      this.lists = undefined;
      throw err;
    });
    return this.lists;
  }

  async sides(blocks: Block[]): Promise<Sides[]> {
    const { names, paths } = await this.load();
    return blocks.map((block) => sidesOf(block, names, paths));
  }

  /** Tiles by the names in `Sides`. Those that don't exist are missing. */
  async tiles(wanted: Iterable<string>): Promise<Map<string, Pixels>> {
    const files = [...new Set([...wanted].filter(Boolean).map((name) => name.replace(/(@r)+$/, '')))];
    const tiles = new Map<string, Pixels>();
    const next = async (): Promise<void> => {
      for (let name = files.pop(); name; name = files.pop()) {
        const png = await this.fetch(`${name}.png`);
        const tga = png ? null : await this.fetch(`${name}.tga`);
        if (!png && !tga) continue;
        try {
          tiles.set(name, toTile(png ? decodePng(png) : decodeTga(tga!), name));
        } catch {
          // An unusual image is like a missing one.
        }
      }
    };
    await Promise.all(Array.from({ length: 8 }, next));
    for (const name of new Set(wanted)) {
      const [file = '', ...turns] = name.split('@');
      const tile = tiles.get(file);
      if (tile && turns.length) tiles.set(name, turns.reduce(turn, tile));
    }
    return tiles;
  }
}
