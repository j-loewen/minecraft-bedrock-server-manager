import { encodePng, type Pixels } from '../../lib/pixels';
import type { Block, Box } from './blocks';
import { connect, EDGE, GAP, needsConnections, partsOf, SIDES, type Part } from './parts';
import { AIR, FIRST, VOID, type Structure } from './structure';
import { TILE, tilesOf, type Side, type Sides } from './textures';

/** Plans are shown in pieces of this many blocks per side, each an entity in the game. */
export const SECTION = 16;
const OPACITY = 0.7;
/** Each tile has a border that repeats its edge, or its neighbours would show at the edges of blocks. */
const PITCH = TILE + 2;

export interface Section {
  /** Position in the plan, in blocks. */
  x: number;
  y: number;
  z: number;
  /** Number of its model; -1: nothing to see. */
  model: number;
  sides: number;
  /** The block numbers, see `encode`. */
  data: string;
}
export interface Model {
  geometries: object[];
  texture: Buffer;
  sections: Section[];
  sides: number;
}

const SEE_THROUGH = /glass|leaves|(^|_)ice$|slime|honey_block|spawner|vault|beacon|copper_grate|barrier|mangrove_roots|azalea|scaffolding/;
const LIQUID = /^(flowing_)?(water|lava)$/;
const FULL: Box = [0, 0, 0, 16, 16, 16];

interface Look {
  parts: Part[];
  /** Hides what is behind it. */
  solid: boolean;
  /** Between two of the same group, no side is drawn. */
  group: string;
}

function lookOf(block: Block): Look {
  const { name } = block;
  if (LIQUID.test(name)) return { parts: [{ box: [0, 0, 0, 16, 14, 16] }], solid: false, group: name.replace('flowing_', '') };
  const parts = partsOf(block);
  // The rails of two fences go on into each other.
  if (parts) return { parts, solid: false, group: /_fence$/.test(name) ? 'fence' : '' };
  const seeThrough = SEE_THROUGH.test(name);
  return { parts: [{ box: FULL }], solid: !seeThrough, group: seeThrough ? name : '' };
}

const round = (n: number) => Math.round(n * 1000) / 1000;

/** The numbers of the blocks in a section, in the order x, z, y: "number" or "number*times", in base 36. */
function encode(cells: Uint16Array): string {
  const runs: string[] = [];
  for (let i = 0; i < cells.length; ) {
    let end = i + 1;
    while (end < cells.length && cells[end] === cells[i]) end++;
    runs.push(cells[i]!.toString(36) + (end - i > 1 ? `*${(end - i).toString(36)}` : ''));
    i = end;
  }
  return runs.join();
}

function decode(data: string): Uint16Array {
  const cells = new Uint16Array(SECTION ** 3);
  let at = 0;
  for (const run of data.split(',')) {
    const [value = '', times] = run.split('*');
    const end = at + (times ? parseInt(times, 36) : 1);
    cells.fill(parseInt(value, 36), at, end);
    at = end;
  }
  return cells;
}

interface StoredGeometry {
  description: { identifier: string };
  bones: { cubes?: { origin: number[]; pivot?: number[] }[] }[];
}
/**
 * Minecraft lets nobody place a block where an entity is, no matter how small it is. So the entity of a section stands
 * where the plan has no block: near the middle, or else above it. Moves the models accordingly.
 * Returns that place for each section, counted from its corner, and the size the game needs to know when they are in view.
 */
export function anchorModels(sections: Section[], geometries: StoredGeometry[]) {
  const corners = new Map(sections.map((s) => [`${s.x},${s.y},${s.z}`, s]));
  const middle = SECTION / 2;
  const bounds = { width: 0, height: 0 };
  const anchors = sections.map((section): [number, number, number] => {
    if (section.model < 0) return [middle, middle, middle];
    let best: [number, number, number] | undefined;
    let nearest = Infinity;
    decode(section.data).forEach((cell, i) => {
      if (cell >= FIRST) return;
      const [x, y, z] = [i % SECTION, Math.floor(i / SECTION ** 2), Math.floor(i / SECTION) % SECTION];
      const distance = (x - middle) ** 2 + (y - middle) ** 2 + (z - middle) ** 2;
      if (distance < nearest) [nearest, best] = [distance, [x, y, z]];
    });
    for (let up = SECTION; !best; up += SECTION) {
      const above = corners.get(`${section.x},${section.y + up},${section.z}`);
      const cells = above && decode(above.data);
      for (let y = 0; y < SECTION && !best; y++) {
        if (!cells || cells[middle + middle * SECTION + y * SECTION ** 2]! < FIRST) best = [middle, up + y, middle];
      }
    }
    // Models count from the middle of the section, at its lower end. Their z looks the other way.
    const [dx, dy, dz] = [best[0] + 0.5 - middle, best[1] + 0.5, best[2] + 0.5 - middle];
    for (const { cubes } of geometries[section.model]!.bones) {
      for (const { origin, pivot } of cubes ?? []) {
        for (const at of pivot ? [origin, pivot] : [origin]) {
          at[0] = round(at[0]! - dx * 16);
          at[1] = round(at[1]! - dy * 16);
          at[2] = round(at[2]! + dz * 16);
        }
      }
    }
    // It turns around the entity: enough for each direction.
    bounds.width = Math.max(bounds.width, Math.ceil(2 * Math.hypot(Math.abs(dx) + middle, Math.abs(dz) + middle)));
    bounds.height = Math.max(bounds.height, 2 * Math.ceil(Math.max(dy, SECTION - dy)));
    return best;
  });
  for (const { description } of geometries) Object.assign(description, boundsOf(bounds));
  return { anchors, bounds: boundsOf(bounds) };
}
const boundsOf = ({ width, height }: { width: number; height: number }) => ({ visible_bounds_width: width, visible_bounds_height: height, visible_bounds_offset: [0, 0, 0] });

/** All tiles in one image, see-through. The game ignores any other way to make an entity see-through. */
function drawTexture(names: string[], tiles: Map<string, Pixels>, solid: Set<string>) {
  let size = 64;
  while (Math.floor(size / PITCH) ** 2 < names.length) size *= 2;
  const columns = Math.floor(size / PITCH);
  const rgba = Buffer.alloc(size * size * 4);
  const place = new Map<string, [number, number]>();
  names.forEach((name, i) => {
    const [left, top] = [(i % columns) * PITCH + 1, Math.floor(i / columns) * PITCH + 1];
    place.set(name, [left, top]);
    const tile = tiles.get(name)?.rgba;
    for (let y = -1; y <= TILE; y++) {
      for (let x = -1; x <= TILE; x++) {
        const [tx, ty] = [Math.min(TILE - 1, Math.max(0, x)), Math.min(TILE - 1, Math.max(0, y))];
        const from = (ty * TILE + tx) * 4;
        // Unknown textures: a light tile with a darker edge.
        const edge = tx % (TILE - 1) === 0 || ty % (TILE - 1) === 0;
        const [r, g, b, a] = tile ? tile.subarray(from, from + 4) : edge ? [90, 90, 110, 255] : [190, 190, 215, 255];
        // Textures of solid blocks can use this channel for something else, such as where grass gets its colour.
        rgba.set([r!, g!, b!, Math.round((solid.has(name) ? 255 : a!) * OPACITY)], ((top + y) * size + left + x) * 4);
      }
    }
  });
  return { size, place, png: encodePng({ width: size, height: size, rgba }) };
}

/** Models look the other way along z, so turns around x stay as they are and the others change their direction. */
const turnOf = ({ by, around }: NonNullable<Part['turn']>, [x, y, z]: [number, number, number]) => ({
  pivot: [x * 16 + around[0], y * 16 + around[1], -(z * 16 + around[2])].map(round),
  rotation: [by[0], -by[1], -by[2]].map((n) => n || 0),
});

/** Makes what the game shows for a plan. Gives way to other work in between: large plans take seconds. */
export async function buildModel(id: number, { size, palette, cells }: Structure, sides: Sides[], tiles: Map<string, Pixels>, maxSides: number): Promise<Model | null> {
  const [sx, sy, sz] = size;
  const looks = palette.map(lookOf);
  const names = [...new Set(['', ...sides.flatMap(tilesOf)])];
  const texture = drawTexture(names, tiles, new Set(sides.flatMap((s, i) => (looks[i]!.solid ? tilesOf(s) : []))));
  const at = (x: number, y: number, z: number) => (x < 0 || y < 0 || z < 0 || x >= sx || y >= sy || z >= sz ? VOID : cells[x + z * sx + y * sx * sz]!);
  const incomplete = palette.map(needsConnections);
  const connected = new Map<string, Look>();
  /** Like `looks`, for blocks that look different depending on their neighbours. */
  const lookAt = (cell: number, x: number, y: number, z: number): Look => {
    if (!incomplete[cell - FIRST]) return looks[cell - FIRST]!;
    const block = connect(palette[cell - FIRST]!, (side) => {
      const other = at(x + (side === 'east' ? 1 : side === 'west' ? -1 : 0), y, z + (side === 'south' ? 1 : side === 'north' ? -1 : 0));
      return other < FIRST ? undefined : { ...palette[other - FIRST]!, solid: looks[other - FIRST]!.solid };
    });
    const key = `${cell} ${Object.values(block.states).join()}`;
    let look = connected.get(key);
    if (!look) connected.set(key, (look = lookOf(block)));
    return look;
  };

  const geometries: object[] = [];
  const sections: Section[] = [];
  let total = 0;
  for (let y0 = 0; y0 < sy; y0 += SECTION) {
    for (let z0 = 0; z0 < sz; z0 += SECTION) {
      for (let x0 = 0; x0 < sx; x0 += SECTION) {
        await new Promise((resolve) => setImmediate(resolve));
        const own = new Uint16Array(SECTION ** 3);
        const bones = new Map<string, object[]>();
        let count = 0;
        const add = (bone: string, [x1, y1, z1, x2, y2, z2]: number[], uv: Partial<Record<Side, object>>, turned?: object) => {
          const n = Object.keys(uv).length;
          if (!n) return;
          count += n;
          if (!bones.has(bone)) bones.set(bone, []);
          // Models look the other way: north and south, and east and west, change places.
          const { north: south, south: north, east: west, west: east, up, down } = uv;
          bones.get(bone)!.push({
            origin: [x1! * 16, y1! * 16, -z2! * 16].map(round),
            size: [(x2! - x1!) * 16, (y2! - y1!) * 16, (z2! - z1!) * 16].map(round),
            uv: { north, south, east, west, up, down },
            ...turned,
          });
        };
        for (let y = y0; y < Math.min(y0 + SECTION, sy); y++) {
          for (let z = z0; z < Math.min(z0 + SECTION, sz); z++) {
            for (let x = x0; x < Math.min(x0 + SECTION, sx); x++) {
              const cell = at(x, y, z);
              const layer = y - y0;
              own[x - x0 + (z - z0) * SECTION + layer * SECTION * SECTION] = cell;
              if (cell < FIRST) continue;
              const look = lookAt(cell, x, y, z);
              const faces = sides[cell - FIRST]!;
              // In the model, x and z count from the middle of the section.
              const [mx, mz] = [x - x0 - SECTION / 2, z - z0 - SECTION / 2];
              const covers = (nx: number, ny: number, nz: number) => {
                const other = at(nx, ny, nz);
                if (other < FIRST) return false;
                const o = looks[other - FIRST]!;
                return o.solid || (look.group !== '' && o.group === look.group);
              };
              const covered = {
                west: covers(x - 1, y, z), east: covers(x + 1, y, z), north: covers(x, y, z - 1), south: covers(x, y, z + 1),
                down: covers(x, y - 1, z), up: covers(x, y + 1, z),
              };
              for (const { box, areas, pictures, turn, joined } of look.parts) {
                const ends = box.map((n) => n / 16);
                const hidden: Partial<Record<Side, boolean>> = {};
                for (const side of SIDES) {
                  const [edge] = EDGE[side];
                  // What touches a covering neighbour is not drawn, and has no gap to it.
                  hidden[side] = !turn && covered[side] && (edge < 3 ? ends[edge]! <= 0 : ends[edge]! >= 1);
                  // Pictures have no thickness to take a gap from.
                  const flat = box[edge % 3] === box[(edge % 3) + 3];
                  const gap = hidden[side] || flat ? 0 : (joined?.[side] ?? GAP);
                  ends[edge]! += edge < 3 ? gap : -gap;
                }
                const [x1, y1, z1, x2, y2, z2] = ends as Box;
                if (x2 < x1 || y2 < y1 || z2 < z1) continue;
                const own: Record<Side, number[]> = {
                  west: [z1, 1 - y2, z2, 1 - y1], east: [1 - z2, 1 - y2, 1 - z1, 1 - y1], north: [1 - x2, 1 - y2, 1 - x1, 1 - y1], south: [x1, 1 - y2, x2, 1 - y1],
                  down: [x1, z1, x2, z2], up: [x1, z1, x2, z2],
                };
                const uv = (side: Side) => {
                  const [tx, ty] = texture.place.get(faces[pictures?.[side] ?? side] ?? '')!;
                  const [left, top, right, bottom] = (areas?.[side] ?? own[side].map((n) => Math.min(1, Math.max(0, n)) * 16)).map((n) => (n * TILE) / 16) as [number, number, number, number];
                  return { uv: [round(tx + left), round(ty + top)], uv_size: [round(right - left), round(bottom - top)] };
                };
                const uvs: Partial<Record<Side, object>> = {};
                for (const side of SIDES) {
                  const axis = EDGE[side][0] % 3;
                  // Of pictures, the sides without a surface are left out.
                  const surface = [0, 1, 2].every((i) => i === axis || ends[i + 3]! > ends[i]!);
                  if (surface && !hidden[side] && joined?.[side] === undefined) uvs[side] = uv(side);
                }
                const placed = [mx + x1, layer + y1, mz + z1, mx + x2, layer + y2, mz + z2];
                add(`l${layer}`, placed, uvs, turn && turnOf(turn, [mx, layer, mz]));
                // Only drawn while the layers above are hidden.
                if (hidden.up) add(`t${layer}`, placed, { up: uv('up') });
              }
            }
          }
        }
        if (own.every((cell) => cell === VOID)) continue;
        total += count;
        if (total > maxSides) return null;
        if (count) {
          geometries.push({
            description: {
              identifier: `geometry.bsm_plans.p${id}_${geometries.length}`,
              texture_width: texture.size,
              texture_height: texture.size,
            },
            bones: [{ name: 'root', pivot: [0, 0, 0] }, ...[...bones].map(([name, cubes]) => ({ name, parent: 'root', pivot: [0, 0, 0], cubes }))],
          });
        }
        sections.push({ x: x0, y: y0, z: z0, model: count ? geometries.length - 1 : -1, sides: count, data: encode(own) });
      }
    }
  }
  return { geometries, texture: texture.png, sections, sides: total };
}

/** How often a structure has each block, without air. */
export function countBlocks({ palette, cells }: Structure): number[] {
  const counts = new Array<number>(palette.length + FIRST).fill(0);
  for (const cell of cells) counts[cell]!++;
  return counts.slice(AIR + 1);
}
