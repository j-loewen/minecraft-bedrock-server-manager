import { shapeOf, type Block, type Box } from './blocks';
import type { Picture, Side } from './textures';

/**
 * What blocks look like. Minecraft's own table (see blocks.ts) only has the shapes that players can touch: right for
 * stairs or slabs, but a fence would be a solid bar and a lantern two plain boxes.
 */

/** A part of a texture: left, top, right, bottom, in 16ths. */
type Area = [number, number, number, number];
/** Degrees around x, y and z of the world, one after the other. A positive turn around y goes from south to east. */
type Turn = [number, number, number];

/** A box with textures. Lengths are 16ths of a block; without a thickness it is a picture seen from both sides. */
export interface Part {
  box: Box;
  /** Without it, a side shows the part of the texture where it is in the block. */
  areas?: Partial<Record<Side, Area>>;
  /** The side of the block whose texture is used, if it is not the same side. */
  pictures?: Partial<Record<Side, Picture>>;
  turn?: { by: Turn; around: [number, number, number] };
  /** Sides that lie against another part and are not drawn → how far they end inside of the box. */
  joined?: Partial<Record<Side, number>>;
}

/** Ghost blocks end this far inside of real ones, which cover them. In blocks. */
export const GAP = 0.02;
const FLAT = ['north', 'east', 'south', 'west'] as const;
type Flat = (typeof FLAT)[number];
export const SIDES: readonly Side[] = [...FLAT, 'up', 'down'];
/** Where each side is in a box, and the side it looks at. */
export const EDGE: Record<Side, [at: number, opposite: Side]> = { west: [0, 'east'], east: [3, 'west'], down: [1, 'up'], up: [4, 'down'], north: [2, 'south'], south: [5, 'north'] };
const MIDDLE: [number, number, number] = [8, 8, 8];

/** The same for all sides. */
const every = <T>(value: T) => Object.fromEntries(SIDES.map((side) => [side, value])) as Record<Side, T>;
const around = <T>(value: T) => ({ north: value, east: value, south: value, west: value });

/** Turned around the middle of the block, clockwise seen from above: north becomes east. */
function quarters(parts: Part[], times: number): Part[] {
  const n = ((times % 4) + 4) % 4;
  if (!n) return parts;
  const move = <T>(sides?: Partial<Record<Side, T>>) =>
    sides && (Object.fromEntries(Object.entries(sides).map(([side, value]) => [side === 'up' || side === 'down' ? side : FLAT[(FLAT.indexOf(side as Flat) + 1) % 4], value])) as Partial<Record<Side, T>>);
  const once = parts.map(({ box: [x1, y1, z1, x2, y2, z2], areas, pictures, turn }): Part => ({
    box: [16 - z2, y1, x1, 16 - z1, y2, x2],
    areas: move(areas),
    pictures: move(pictures),
    turn: turn && { by: [-turn.by[2], turn.by[1], turn.by[0]], around: [16 - turn.around[2], turn.around[1], turn.around[0]] },
  }));
  return quarters(once, n - 1);
}
/** From parts that are made for north. */
const towards = (parts: Part[], side: Side) => quarters(parts, FLAT.indexOf(side as Flat));

/** Turned by `y` around itself, then tipped so that its upper end is at `side`. */
function tip(parts: Part[], side: Side, y = 0): Part[] {
  const by = { up: [0, y, 0], down: [180, y, 0], north: [-90, 0, -y], south: [90, 0, y], east: [0, y, -90], west: [0, y, 90] }[side] as Turn;
  return parts.map((part) => ({ ...part, turn: { by, around: MIDDLE } }));
}

const FULL_AREA: Area = [0, 0, 16, 16];
/** An upright picture from west to east. */
const upright = (picture: Picture, [x1, y1, x2, y2]: Area = FULL_AREA, area: Area = FULL_AREA, z = 8): Part => ({
  box: [x1, y1, z, x2, y2, z],
  areas: { north: area, south: area },
  pictures: { north: picture, south: picture },
});
/** Two pictures that cross each other from corner to corner. */
const cross = (one: Picture = 'north', two: Picture = 'east', side: Side = 'up') => [
  ...tip([upright(one, [0.8, 0, 15.2, 16])], side, 45),
  ...tip([upright(two, [0.8, 0, 15.2, 16])], side, -45),
];
/** A lying picture. */
const lying = (y: number, picture: Picture = 'up'): Part => ({ box: [0, y, 0, 16, y, 16], areas: { up: FULL_AREA, down: FULL_AREA }, pictures: { up: picture, down: picture } });

const CONNECTED = ['north', 'east', 'south', 'west'] as const;
const connection = (side: Flat) => `minecraft:connection_${side}`;

function fence({ name, states }: Block): Part[] {
  const bamboo = name === 'bamboo_fence';
  const parts: Part[] = [{ box: [6, 0, 6, 10, 16, 10], ...(bamboo && { areas: { ...around<Area>([0, 0, 4, 16]), up: [4, 0, 8, 4], down: [4, 0, 8, 4] } }) }];
  for (const side of CONNECTED) {
    if (states[connection(side)] !== true) continue;
    parts.push(...towards([6, 12].map((y): Part => ({ box: [7, y, 0, 9, y + 3, 6], ...(bamboo && { areas: every<Area>(y > 6 ? [9, 0, 15, 3] : [5, 4, 11, 7]) }) })), side));
  }
  return parts;
}

function gate({ name, states }: Block): Part[] {
  const bamboo = name === 'bamboo_fence_gate';
  const [post, bar, middle] = (bamboo ? [[0, 0, 2, 11], [3, 1, 7, 4], [8, 1, 10, 10]] : []) as Area[];
  const part = (box: Box, area?: Area): Part => ({ box, ...(area && { areas: every(area) }) });
  // Made for north and south.
  const parts = [part([0, 5, 7, 2, 16, 9], post), part([14, 5, 7, 16, 16, 9], post)];
  if (states.open_bit === true) {
    for (const x of [0, 14]) parts.push(part([x, 6, 1, x + 2, 15, 3], middle), part([x, 6, 3, x + 2, 9, 7], bar), part([x, 12, 3, x + 2, 15, 7], bar));
  } else {
    parts.push(part([6, 6, 7, 10, 15, 9], bamboo ? [8, 1, 10, 10] : undefined));
    for (const x of [2, 10]) parts.push(part([x, 6, 7, x + 4, 9, 9], bar), part([x, 12, 7, x + 4, 15, 9], bar));
  }
  const down = states.in_wall_bit === true ? 3 : 0;
  for (const { box } of parts) [box[1], box[4]] = [box[1] - down, box[4] - down];
  return towards(parts, String(states['minecraft:cardinal_direction'] ?? 'north') as Side);
}

/** Glass panes and bars: the edges have a texture of their own. */
const pane = (boxes: Box[]) =>
  boxes.map((box): Part => {
    const [broad, narrow]: [Picture, Picture] = ['north', 'east'];
    const alongZ = box[5] - box[2] > box[3] - box[0];
    const [ns, ew] = alongZ ? [narrow, broad] : [broad, narrow];
    return { box, pictures: { north: ns, south: ns, east: ew, west: ew, up: narrow, down: narrow } };
  });

function lantern({ states }: Block): Part[] {
  const up = states.hanging === true ? 1 : 0;
  const body: Part[] = [
    { box: [5, up, 5, 11, up + 7, 11], areas: { ...around<Area>([0, 2, 6, 9]), up: [0, 9, 6, 15], down: [0, 9, 6, 15] } },
    { box: [6, up + 7, 6, 10, up + 9, 10], areas: { ...around<Area>([1, 0, 5, 2]), up: [1, 10, 5, 14], down: [1, 10, 5, 14] } },
  ];
  const chain = up
    ? [...tip([upright('north', [6.5, 11, 9.5, 15], [11, 1, 14, 5])], 'up', 45), ...tip([upright('north', [6.5, 10, 9.5, 16], [11, 6, 14, 12])], 'up', -45)]
    : [...tip([upright('north', [6.5, 9, 9.5, 11], [11, 1, 14, 3])], 'up', 45), ...tip([upright('north', [6.5, 9, 9.5, 11], [11, 10, 14, 12])], 'up', -45)];
  return [...body, ...chain];
}

function chain({ states }: Block): Part[] {
  const side: Side = states.pillar_axis === 'x' ? 'east' : states.pillar_axis === 'z' ? 'north' : 'up';
  // Its links are in two textures, which `sidesOf` leaves as they are for this block.
  return [...tip([upright('north', [6.5, 0, 9.5, 16], [0, 0, 3, 16])], side, 45), ...tip([upright('up', [6.5, 0, 9.5, 16], [0, 0, 3, 16])], side, -45)];
}

const TORCH: Pick<Part, 'areas'> = { areas: { ...around<Area>([7, 6, 9, 16]), up: [7, 6, 9, 8], down: [7, 14, 9, 16] } };
function torch(wall: Flat | undefined): Part[] {
  if (!wall) return [{ box: [7, 0, 7, 9, 10, 9], ...TORCH }];
  return towards([{ box: [7, 3.5, -1, 9, 13.5, 1], ...TORCH, turn: { by: [22.5, 0, 0], around: [8, 3.5, 0] } }], wall);
}

/** Torches on a repeater or comparator: only their upper end. */
const smallTorch = (x: number, z: number, top: number): Part => ({
  box: [x, 2, z, x + 2, top, z + 2],
  areas: { ...around<Area>([7, 6, 9, 6 + top - 2]), up: [7, 6, 9, 8] },
  pictures: every('extra' as const),
});
function repeater({ name, states }: Block): Part[] {
  const top: Part[] = /repeater$/.test(name)
    ? [smallTorch(7, 2, 7), smallTorch(7, 6 + 2 * Number(states.repeater_delay ?? 0), 7)]
    : [smallTorch(4, 11, 7), smallTorch(10, 11, 7), smallTorch(7, 2, 5)];
  const towardsSouth = quarters(top, FLAT.indexOf(String(states['minecraft:cardinal_direction'] ?? 'south') as Flat) - 2);
  return [{ box: [0, 0, 0, 16, 2, 16] }, ...towardsSouth];
}

function rail({ states }: Block): Part[] {
  const climbs = ({ 2: 'east', 3: 'west', 4: 'north', 5: 'south' } as const)[Number(states.rail_direction ?? 0)];
  if (!climbs) return [lying(1)];
  const by = { north: [45, 0, 0], south: [-45, 0, 0], east: [0, 0, 45], west: [0, 0, -45] }[climbs] as Turn;
  const longer = 8 * Math.SQRT2 - 8;
  const [x, z] = climbs === 'north' || climbs === 'south' ? [0, longer] : [longer, 0];
  return [{ ...lying(9), box: [-x, 9, -z, 16 + x, 9, 16 + z], turn: { by, around: [8, 9, 8] } }];
}

function lever({ states }: Block): Part[] {
  const direction = String(states.lever_direction ?? 'up_north_south');
  const on = states.open_bit === true;
  const stick = (box: Box, by: Turn, at: [number, number, number]): Part => ({ box, areas: TORCH.areas, pictures: every('north' as const), turn: { by, around: at } });
  const base = (box: Box): Part => ({ box, pictures: every('east' as const) });
  const flat = FLAT.find((side) => side === direction);
  // On a wall that is in the south, so it looks to the north.
  if (flat) return towards([base([5, 4, 13, 11, 12, 16]), stick([7, 8, 14, 9, 18, 16], [on ? -135 : -45, 0, 0], [8, 8, 15])], flat);
  const parts = direction.startsWith('down')
    ? [base([5, 13, 4, 11, 16, 12]), stick([7, 15, 7, 9, 25, 9], [on ? 135 : -135, 0, 0], [8, 15, 8])]
    : [base([5, 0, 4, 11, 3, 12]), stick([7, 1, 7, 9, 11, 9], [on ? 45 : -45, 0, 0], [8, 1, 8])];
  return quarters(parts, direction.endsWith('east_west') ? 1 : 0);
}

const FACING: Side[] = ['down', 'up', 'north', 'south', 'west', 'east'];
function rod({ name, states }: Block): Part[] {
  let side = FACING[Number(states.facing_direction ?? 1)] ?? 'up';
  const ends = (area: Area) => ({ up: area, down: area });
  if (/lightning_rod$/.test(name)) {
    return tip([
      { box: [7, 0, 7, 9, 12, 9], areas: { ...around<Area>([0, 4, 2, 16]), ...ends([0, 4, 2, 6]) } },
      { box: [6, 12, 6, 10, 16, 10], areas: every<Area>([0, 0, 4, 4]) },
    ], side);
  }
  // End rods say where they stand if they are on a wall.
  if (side !== 'up' && side !== 'down') side = EDGE[side][1];
  return tip([
    { box: [6, 0, 6, 10, 1, 10], areas: { ...around<Area>([2, 6, 6, 7]), ...ends([2, 2, 6, 6]) } },
    { box: [7, 1, 7, 9, 16, 9], areas: { ...around<Area>([0, 0, 2, 15]), ...ends([2, 0, 4, 2]) } },
  ], side);
}

function campfire({ states }: Block): Part[] {
  const log = (box: Box): Part => {
    const alongZ = box[5] - box[2] > box[3] - box[0];
    const [long, end]: [Area, Area] = [[0, 0, 16, 4], [0, 4, 4, 8]];
    return { box, areas: { ...every(long), ...(alongZ ? { north: end, south: end } : { east: end, west: end }) }, pictures: every('down' as const) };
  };
  const lit = states.extinguished !== true;
  const parts: Part[] = [
    log([1, 0, 0, 5, 4, 16]), log([11, 0, 0, 15, 4, 16]), log([0, 3, 11, 16, 7, 15]), log([0, 3, 1, 16, 7, 5]),
    { box: [5, 0, 0, 11, 1, 16], areas: every<Area>([4, 8, 10, 16]), pictures: every<Picture>(lit ? 'north' : 'down') },
  ];
  const facing = String(states['minecraft:cardinal_direction'] ?? 'north') as Side;
  return [...towards(parts, facing), ...(lit ? [45, -45].flatMap((y) => tip([upright('up', [0.8, 1, 15.2, 17])], 'up', y)) : [])];
}

const BOARD = 4 / 3;
/** The plate of a sign or the cloth of a banner. Its texture is as large as the part of it that is needed. */
const plate = (box: Box): Part => ({ box, areas: { ...every<Area>([0, 0, BOARD, BOARD]), north: [0, 0, 16, 8], south: [0, 0, 16, 8] } });
/** Signs and banners on the ground have 16 directions, from south over west. */
const compass = (parts: Part[], states: Block['states']) =>
  parts.map((part): Part => ({ ...part, turn: { by: [0, -22.5 * Number(states.ground_sign_direction ?? 0), 0], around: MIDDLE } }));
function sign({ name, states }: Block): Part[] {
  const [from, to] = [8 - BOARD / 2, 8 + BOARD / 2];
  const wall = FACING[Number(states.facing_direction ?? 2)] ?? 'north';
  if (/hanging_sign$/.test(name)) {
    const parts: Part[] = [{ box: [1, 0, 7, 15, 10, 9] }];
    const free = states.hanging === true && states.attached_bit === true;
    for (const x of [3, 12]) parts.push({ box: [x, 10, 7.5, x + 1, states.hanging === true ? 16 : 14, 8.5] });
    if (states.hanging !== true) parts.push({ box: [0, 14, 6, 16, 16, 10] });
    return free ? compass(parts, states) : towards(parts, wall);
  }
  if (/wall_banner$/.test(name)) return towards([plate([BOARD, -14, 14.6, 16 - BOARD, 12.5, 15.3]), { box: [BOARD, 12.5, 14.6, 16 - BOARD, 13.8, 16] }], wall);
  if (/banner$/.test(name)) {
    const pole: Part = { box: [from, 0, from, to, 28, to], areas: every<Area>([0, 0, BOARD, 16]) };
    return compass([pole, plate([BOARD, 2, to, 16 - BOARD, 28.7, to + 0.7])], states);
  }
  return compass([{ box: [from, 0, from, to, 9.3, to] }, plate([0, 9.3, from, 16, 17.3, to])], states);
}

/** Candles by their number: position and height. */
const CANDLES = [[[7, 7, 6]], [[9, 6, 6], [5, 7, 5]], [[8, 6, 6], [5, 7, 5], [7, 9, 3]], [[8, 5, 6], [5, 5, 5], [9, 8, 5], [6, 8, 3]]];
const candle = (x: number, z: number, height: number, from = 0, picture?: Picture): Part[] => [
  { box: [x, from, z, x + 2, from + height, z + 2], areas: { ...around<Area>([0, 8, 2, 8 + height]), up: [0, 6, 2, 8], down: [0, 14, 2, 16] }, ...(picture && { pictures: every(picture) }) },
  { ...upright(picture ?? 'north', [x + 0.5, from + height, x + 1.5, from + height + 1], [0, 5, 1, 6], z + 1), turn: { by: [0, 45, 0], around: [x + 1, 0, z + 1] } },
];
const PICKLES = [[[6, 6, 6]], [[3, 3, 6], [8, 8, 4]], [[6, 9, 6], [2, 2, 4], [8, 4, 6]], [[2, 2, 6], [9, 10, 4], [9, 2, 6], [2, 8, 7]]];

function bell({ states }: Block): Part[] {
  const parts: Part[] = [
    { box: [5, 6, 5, 11, 13, 11], areas: { ...around<Area>([1, 0, 7, 7]), up: [1, 1, 7, 7] } },
    { box: [4, 4, 4, 12, 6, 12], areas: { ...around<Area>([0, 7, 8, 9]), up: [0, 0, 8, 8], down: [0, 0, 8, 8] } },
  ];
  const wood = (box: Box): Part => ({ box, pictures: every('east' as const) });
  const stone = (box: Box): Part => ({ box, pictures: every('west' as const) });
  const direction = Number(states.direction ?? 0);
  if (states.attachment === 'hanging') return [...parts, wood([7, 13, 7, 9, 16, 9])];
  if (states.attachment === 'multiple') return [...parts, ...quarters([wood([7, 13, 0, 9, 15, 16])], direction)];
  if (states.attachment === 'side') {
    const wall = wallOf(boxesOf({ name: 'bell', states })) ?? 'north';
    return [...parts, ...towards([wood([7, 13, 0, 9, 15, 13])], wall)];
  }
  return [...parts, ...quarters([wood([2, 13, 7, 14, 15, 9]), stone([0, 0, 6, 2, 16, 10]), stone([14, 0, 6, 16, 16, 10])], direction)];
}

function grindstone(boxes: Box[]): Part[] {
  // The largest box is the stone, the others hold it. The stone's round side is as wide as its shorter side.
  const volume = ([x1, y1, z1, x2, y2, z2]: Box) => (x2 - x1) * (y2 - y1) * (z2 - z1);
  const stone = boxes.reduce((a, b) => (volume(b) > volume(a) ? b : a));
  const alongX = stone[3] - stone[0] < stone[5] - stone[2];
  const flat = alongX ? ['east', 'west'] : ['north', 'south'];
  return boxes.map((box): Part => {
    if (box !== stone) return { box, pictures: every('down' as const) };
    const of = <T>(side: T, round: T) => Object.fromEntries(SIDES.map((s) => [s, flat.includes(s) ? side : round])) as Record<Side, T>;
    return { box, areas: of<Area>([0, 0, 12, 12], [0, 0, 8, 12]), pictures: of<Picture>('south', 'up') };
  });
}

function lectern({ states }: Block): Part[] {
  const facing = FLAT.indexOf(String(states['minecraft:cardinal_direction'] ?? 'north') as Flat);
  return [
    { box: [0, 0, 0, 16, 2, 16], pictures: every('down' as const) },
    ...quarters([{ box: [4, 2, 4, 12, 14, 12], pictures: { north: 'down', south: 'down', east: 'down', west: 'down' } }], facing),
    { box: [0, 12, 3, 16, 16, 16], areas: { up: [0, 1, 16, 14] }, pictures: { ...around<Picture>('down'), down: 'down' }, turn: { by: [-22.5, -90 * facing, 0], around: MIDDLE } },
  ];
}

function cocoa({ states }: Block, boxes: Box[]): Part[] {
  const age = Math.min(2, Number(states.age ?? 0));
  const wide = 4 + 2 * age;
  const top: Area = [0, 0, Math.min(7, wide), Math.min(7, wide)];
  const wall = wallOf(boxes) ?? 'north';
  const stem: Part = { ...upright('north', [0, 12, 4, 16], [12, 0, 16, 4]), box: [8, 12, 0, 8, 16, 4], areas: { east: [16, 0, 12, 4], west: [12, 0, 16, 4] }, pictures: undefined };
  return [...boxes.map((box): Part => ({ box, areas: { ...around<Area>([15 - wide, 4, 15, 9 + 2 * age]), up: top, down: top } })), ...towards([stem], wall)];
}

function bamboo({ states }: Block): Part[] {
  const half = states.bamboo_stalk_thickness === 'thick' ? 1.5 : 1;
  const leaves = ({ small_leaves: 'south', large_leaves: 'up' } as const)[String(states.bamboo_leaf_size) as 'small_leaves'];
  const stalk: Part = { box: [8 - half, 0, 8 - half, 8 + half, 16, 8 + half], areas: { ...around<Area>([0, 0, 2 * half, 16]), up: [13, 0, 16, 3], down: [13, 0, 16, 3] }, pictures: every('north' as const) };
  return [stalk, ...(leaves ? cross(leaves, leaves) : [])];
}

/** Fans of coral grow from the middle, or from a wall. */
function coralFan(wall: Flat | undefined): Part[] {
  const turns = wall ? [-90 * FLAT.indexOf(wall) + 180] : [0, 90, 180, 270];
  const tilts = wall ? [22.5, -22.5] : [22.5];
  // Tilted at its lower end, which is in the south of this part, then turned around the middle.
  return turns.flatMap((y) =>
    tilts.map((tilt): Part => {
      const from = wall ? 14 : 8;
      const height = wall ? 8 : 0;
      return { ...lying(height), box: [0, height, from - 16, 16, height, from], turn: { by: [tilt, y, 0], around: [8, height, 8] } };
    }),
  );
}

/** The wall that something hangs on: it is at that side, but not at the opposite one. */
function wallOf(boxes: Box[]): Flat | undefined {
  // Cocoa and grindstones leave a small gap.
  const near = ([x1, , z1, x2, , z2]: Box): Record<Flat, number> => ({ west: x1, east: 16 - x2, north: z1, south: 16 - z2 });
  const free = FLAT.map((side) => Math.min(...boxes.map((box) => near(box)[side])));
  return FLAT.find((_, i) => free[i]! <= 1 && free[(i + 2) % 4]! > 1);
}

/** Thin layers on the sides of a block, such as vines: a picture on each side. */
function layers(name: string, boxes: Box[]): Part[] {
  const depth = name === 'ladder' ? 0.8 : 0.2;
  const parts: Part[] = [];
  for (const side of SIDES) {
    // The game's vines have no part under a ceiling.
    if (name === 'vine' && (side === 'up' || side === 'down')) continue;
    const [at] = EDGE[side];
    const [edge, axis] = [at < 3 ? 0 : 16, at % 3];
    const covers = boxes.some((box) => box[at] === edge && box[axis + 3]! - box[axis]! <= 3 && [0, 1, 2].every((i) => i === axis || box[i + 3]! - box[i]! >= 13));
    if (!covers) continue;
    const box: Box = [0, 0, 0, 16, 16, 16];
    box[axis] = box[axis + 3] = edge ? 16 - depth : depth;
    parts.push({ box });
  }
  return parts;
}

/** As the table has it. */
function boxesOf(block: Block): Box[] {
  return (shapeOf(block) ?? []).map((box) => box.map((n) => n * 16) as Box);
}

const CROSS = /sapling|tulip|orchid|poppy|dandelion|allium|bluet|daisy|cornflower|lily_of|wither_rose|torchflower|mushroom$|fungus|roots$|sprouts|short_grass|tall_grass|dry_grass|fern|dead_?bush|bush$|shrub$|berry|^web$|reeds|kelp|seagrass|(cave|weeping|twisting)_vines|fire$|coral$|lilac|peony|sunflower|pitcher|(melon|pumpkin)_stem$|pointed_dripstone|sulfur_spike|eyeblossom|propagule|hanging_moss|spore_blossom/;
const PLANTS = /^(wheat|carrots|potatoes|beetroot|nether_wart)$/;

/** Blocks that are not just the boxes of their shape. */
function special(block: Block, boxes: Box[]): Part[] | undefined {
  const { name, states } = block;
  if (/_fence$/.test(name)) return fence(block);
  if (/fence_gate$/.test(name)) return gate(block);
  if (isPane(name)) return pane(boxes);
  if (/lantern$/.test(name) && 'hanging' in states) return lantern(block);
  if (/(^|_)chain$/.test(name)) return chain(block);
  if (/(^|_)torch$/.test(name)) return torch(FLAT.find((side) => side === states.torch_facing_direction));
  if (/_(repeater|comparator)$/.test(name)) return repeater(block);
  if (/(^|_)rail$/.test(name)) return rail(block);
  if (name === 'lever') return lever(block);
  if (/^end_rod$|lightning_rod$/.test(name)) return rod(block);
  if (/campfire$/.test(name)) return campfire(block);
  // Signs on walls are boxes anyway.
  if (/standing_sign$|hanging_sign$|_banner$/.test(name)) return sign(block);
  if (/(^|_)candle$/.test(name)) return (CANDLES[Number(states.candles ?? 0)] ?? CANDLES[0]!).flatMap(([x, z, height]) => candle(x!, z!, height!));
  if (/candle_cake$/.test(name)) return [{ box: [1, 0, 1, 15, 8, 15] }, ...candle(7, 7, 6, 8, 'extra')];
  if (name === 'sea_pickle') {
    return (PICKLES[Number(states.cluster_count ?? 0)] ?? PICKLES[0]!).map(([x, z, height]): Part => ({
      box: [x!, 0, z!, x! + 4, height!, z! + 4],
      areas: { ...around<Area>([4, 5, 8, 5 + height!]), up: [8, 1, 12, 5], down: [8, 1, 12, 5] },
    }));
  }
  if (name === 'bell') return bell(block);
  if (name === 'grindstone' && boxes.length) return grindstone(boxes);
  if (name === 'lectern') return lectern(block);
  if (name === 'cocoa') return cocoa(block, boxes);
  if (name === 'bamboo') return bamboo(block);
  if (name === 'stonecutter_block') {
    const alongZ = /east|west/.test(String(states['minecraft:cardinal_direction']));
    return [{ box: [0, 0, 0, 16, 9, 16], pictures: around<Picture>('north') }, ...quarters([upright('east', [1, 9, 15, 16], [1, 9, 15, 16])], alongZ ? 1 : 0)];
  }
  if (name === 'brewing_stand') {
    const foot = (x: number, z: number): Part => ({ box: [x, 0, z, x + 6, 2, z + 6], pictures: every('down' as const) });
    const arm = (y: number): Part => ({ ...upright('north', [8, 0, 16, 16], [8, 0, 16, 16]), turn: { by: [0, y, 0], around: MIDDLE } });
    return [{ box: [7, 0, 7, 9, 14, 9], areas: { ...around<Area>([7, 2, 9, 16]), up: [7, 2, 9, 4] } }, foot(9, 5), foot(1, 1), foot(1, 9), arm(0), arm(135), arm(225)];
  }
  if (name === 'cauldron') {
    return boxes.map((box): Part => ({ box, pictures: around<Picture>('north') })).concat(Number(states.fill_level ?? 0) > 0 ? [{ box: [2, 6 + Number(states.fill_level) * 1.5, 2, 14, 6 + Number(states.fill_level) * 1.5, 14], pictures: { up: 'west', down: 'west' } }] : []);
  }
  if (/azalea$/.test(name)) return [{ box: [0, 5, 0, 16, 16, 16], pictures: { ...around<Picture>('north'), down: 'up' } }, ...cross('east', 'east')];
  if (name === 'tripwire_hook') {
    const wall = wallOf(boxes) ?? 'south';
    const ring: Part = { box: [5, 5, 10, 11, 5, 16], areas: { up: [5, 3, 11, 9], down: [5, 3, 11, 9] }, pictures: { up: 'north', down: 'north' } };
    return quarters([{ box: [6, 1, 14, 10, 9, 16], pictures: every('down' as const) }, ring], FLAT.indexOf(wall) - 2);
  }
  if (/coral_(wall_)?fan$/.test(name)) return coralFan(/wall_fan$/.test(name) ? wallOf(boxes) : undefined);
  if (/^(ladder|vine|glow_lichen|resin_clump|sculk_vein)$/.test(name)) return layers(name, boxes);
  if (name === 'waterlily') return [lying(0.25)];
  if (/^(pink_petals|wildflowers|leaf_litter)$/.test(name)) return boxes.map((box): Part => ({ box: [box[0], box[4], box[2], box[3], box[4], box[5]] }));
  if (/^amethyst_cluster$|amethyst_bud$/.test(name)) return cross('north', 'north', SIDES.find((side) => side === states['minecraft:block_face']) ?? 'up');
  // Four rows, one pixel in the ground.
  if (PLANTS.test(name)) return [4, 12].flatMap((z) => [0, 1].flatMap((n) => quarters([upright('north', [0, -1, 16, 15], FULL_AREA, z)], n)));
  if (CROSS.test(name)) return cross();
  return undefined;
}

export const isPane = (name: string) => /glass_pane$|(^|_)bars$/.test(name);

/** Where parts of a block touch each other, nothing is drawn and there is no gap. */
function join(parts: Part[]): Part[] {
  return parts.map((part) => {
    if (part.turn) return part;
    const joined: Part['joined'] = {};
    for (const side of SIDES) {
      const [at, opposite] = EDGE[side];
      const others = [0, 1, 2].filter((i) => i !== at % 3);
      for (const { box, turn } of parts) {
        if (turn || box === part.box || box[EDGE[opposite][0]] !== part.box[at] || box[at % 3] === box[(at % 3) + 3]) continue;
        if (!others.every((i) => box[i]! <= part.box[i]! && box[i + 3]! >= part.box[i + 3]!)) continue;
        // The larger side keeps its gap, so the smaller one goes on to it.
        joined[side] = others.every((i) => box[i] === part.box[i] && box[i + 3] === part.box[i + 3]) ? 0 : -GAP;
      }
    }
    return { ...part, joined };
  });
}

/** What a block consists of; undefined: a whole block. */
export function partsOf(block: Block): Part[] | undefined {
  const boxes = boxesOf(block);
  const own = special(block, boxes);
  if (own?.length) return join(own);
  const whole = !boxes.length || (boxes.length === 1 && boxes[0]!.every((n, i) => n === (i < 3 ? 0 : 16)));
  return whole ? undefined : join(boxes.map((box) => ({ box })));
}

/** Files of older versions don't say which sides of fences and panes are connected. */
export function needsConnections({ name, states }: Block): boolean {
  return (/_fence$/.test(name) || isPane(name)) && CONNECTED.some((side) => states[connection(side)] === undefined);
}
/** The same block with its connections. `next` gives the block at a side, and whether it is a solid one. */
export function connect(block: Block, next: (side: Flat) => { name: string; solid: boolean; states: Block['states'] } | undefined): Block {
  const states = { ...block.states };
  for (const side of CONNECTED) {
    const other = next(side);
    if (states[connection(side)] !== undefined) continue;
    states[connection(side)] = !!other && (other.solid || connects(block.name, other, side));
  }
  return { name: block.name, states };
}
function connects(name: string, other: { name: string; states: Block['states'] }, side: Flat): boolean {
  if (isPane(name)) return isPane(other.name) || /_wall$/.test(other.name);
  if (/fence_gate$/.test(other.name)) return /east|west/.test(String(other.states['minecraft:cardinal_direction'])) === (side === 'north' || side === 'south');
  // Fences of nether brick only connect to each other.
  return /_fence$/.test(other.name) && (name === 'nether_brick_fence') === (other.name === 'nether_brick_fence');
}
