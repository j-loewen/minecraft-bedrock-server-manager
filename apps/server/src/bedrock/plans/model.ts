import { encodePng, type Pixels } from '../../lib/pixels';
import { shapeOf, type Block, type Box } from './blocks';
import { AIR, FIRST, VOID, type Structure } from './structure';
import { TILE, type Side, type Sides } from './textures';

/** Plans are shown in pieces of this many blocks per side, each an entity in the game. */
export const SECTION = 16;
/** Ghost blocks end this far inside of real ones, which cover them. */
const GAP = 0.02;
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

const CROSS = /sapling|tulip|orchid|poppy|dandelion|allium|bluet|daisy|cornflower|lily_of|wither_rose|torch|mushroom|fungus|roots$|sprouts|short_grass|tall_grass|fern|dead_?bush|deadbush|bush$|berry|web$|reeds|kelp|seagrass|(cave|weeping|twisting)_vines|fire$|coral$|(bud|cluster)$|lilac|peony|sunflower|pitcher|wheat|carrots|potatoes|beetroot|nether_wart$|(melon|pumpkin)_stem$|dripstone|eyeblossom|propagule|bamboo$|chain$|lantern$/;
const SEE_THROUGH = /glass|leaves|(^|_)ice$|slime|honey_block|spawner|vault|beacon|copper_grate|barrier|mangrove_roots|azalea|scaffolding/;
const LIQUID = /^(flowing_)?(water|lava)$/;
const FULL: Box = [0, 0, 0, 1, 1, 1];

interface Look {
  boxes: Box[];
  cross: boolean;
  /** Hides what is behind it. */
  solid: boolean;
  /** Between two of the same group, no side is drawn. */
  group: string;
}

function lookOf(block: Block): Look {
  const { name } = block;
  const boxes = shapeOf(block);
  const full = !boxes || (boxes.length === 1 && boxes[0]!.every((n, i) => n === FULL[i]));
  if (LIQUID.test(name)) return { boxes: [[0, 0, 0, 1, 0.875, 1]], cross: false, solid: false, group: name.replace('flowing_', '') };
  // Its full shape is only where players can touch it.
  const cross = CROSS.test(name) && (!full || /sunflower|lilac|peony|pitcher|tall_grass|fern/.test(name)) && name !== 'sea_lantern';
  if (full) return { boxes: [FULL], cross, solid: !cross && !SEE_THROUGH.test(name), group: !cross && SEE_THROUGH.test(name) ? name : '' };
  return { boxes: boxes.length ? boxes : [FULL], cross, solid: false, group: '' };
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
  bones: { cubes?: { origin: number[] }[] }[];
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
      for (const { origin } of cubes ?? []) {
        origin[0] = round(origin[0]! - dx * 16);
        origin[1] = round(origin[1]! - dy * 16);
        origin[2] = round(origin[2]! + dz * 16);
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

/** Makes what the game shows for a plan. Gives way to other work in between: large plans take seconds. */
export async function buildModel(id: number, { size, palette, cells }: Structure, sides: Sides[], tiles: Map<string, Pixels>, maxSides: number): Promise<Model | null> {
  const [sx, sy, sz] = size;
  const looks = palette.map(lookOf);
  const names = [...new Set(['', ...sides.flatMap((s) => Object.values(s))])];
  const texture = drawTexture(names, tiles, new Set(sides.flatMap((s, i) => (looks[i]!.solid ? Object.values(s) : []))));
  const at = (x: number, y: number, z: number) => (x < 0 || y < 0 || z < 0 || x >= sx || y >= sy || z >= sz ? VOID : cells[x + z * sx + y * sx * sz]!);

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
        const add = (bone: string, [x1, y1, z1, x2, y2, z2]: number[], uv: Partial<Record<Side, object>>) => {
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
          });
        };
        for (let y = y0; y < Math.min(y0 + SECTION, sy); y++) {
          for (let z = z0; z < Math.min(z0 + SECTION, sz); z++) {
            for (let x = x0; x < Math.min(x0 + SECTION, sx); x++) {
              const cell = at(x, y, z);
              const layer = y - y0;
              own[x - x0 + (z - z0) * SECTION + layer * SECTION * SECTION] = cell;
              if (cell < FIRST) continue;
              const look = looks[cell - FIRST]!;
              const faces = sides[cell - FIRST]!;
              // In the model, x and z count from the middle of the section.
              const [mx, mz] = [x - x0 - SECTION / 2, z - z0 - SECTION / 2];
              const uv = (side: Side, left: number, top: number, right: number, bottom: number) => {
                const [tx, ty] = texture.place.get(faces[side])!;
                return { uv: [round(tx + left * TILE), round(ty + top * TILE)], uv_size: [round((right - left) * TILE), round((bottom - top) * TILE)] };
              };
              if (look.cross) {
                const shape = look.boxes.reduce((a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.min(a[2], b[2]), Math.max(a[3], b[3]), Math.max(a[4], b[4]), Math.max(a[5], b[5])]);
                // Around the middle of the shape, so that a torch is at its wall.
                const [cx, cz] = [mx + (shape[0] + shape[3]) / 2, mz + (shape[2] + shape[5]) / 2];
                const [low, high] = [layer + GAP, layer + 1 - GAP];
                const picture = (side: Side) => uv(side, 0, 0, 1, 1);
                add(`l${layer}`, [cx - 0.45, low, cz, cx + 0.45, high, cz], { north: picture('north'), south: picture('south') });
                add(`l${layer}`, [cx, low, cz - 0.45, cx, high, cz + 0.45], { east: picture('east'), west: picture('west') });
                continue;
              }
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
              for (const [bx1, by1, bz1, bx2, by2, bz2] of look.boxes) {
                // What touches a covering neighbour is not drawn, and has no gap to it.
                const hidden = {
                  west: bx1 <= 0 && covered.west, east: bx2 >= 1 && covered.east, north: bz1 <= 0 && covered.north, south: bz2 >= 1 && covered.south,
                  down: by1 <= 0 && covered.down, up: by2 >= 1 && covered.up,
                };
                const [x1, x2] = [Math.max(0, bx1 + (hidden.west ? 0 : GAP)), Math.min(1, bx2 - (hidden.east ? 0 : GAP))];
                const [y1, y2] = [Math.max(0, by1 + (hidden.down ? 0 : GAP)), Math.min(1, by2 - (hidden.up ? 0 : GAP))];
                const [z1, z2] = [Math.max(0, bz1 + (hidden.north ? 0 : GAP)), Math.min(1, bz2 - (hidden.south ? 0 : GAP))];
                if (x2 <= x1 || y2 <= y1 || z2 <= z1) continue;
                const box = [mx + x1, layer + y1, mz + z1, mx + x2, layer + y2, mz + z2];
                const uvs: Partial<Record<Side, object>> = {};
                if (!hidden.west) uvs.west = uv('west', z1, 1 - y2, z2, 1 - y1);
                if (!hidden.east) uvs.east = uv('east', 1 - z2, 1 - y2, 1 - z1, 1 - y1);
                if (!hidden.north) uvs.north = uv('north', 1 - x2, 1 - y2, 1 - x1, 1 - y1);
                if (!hidden.south) uvs.south = uv('south', x1, 1 - y2, x2, 1 - y1);
                if (!hidden.down) uvs.down = uv('down', x1, z1, x2, z2);
                const top = uv('up', x1, z1, x2, z2);
                if (!hidden.up) uvs.up = top;
                add(`l${layer}`, box, uvs);
                // Only drawn while the layers above are hidden.
                if (hidden.up) add(`t${layer}`, box, { up: top });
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
