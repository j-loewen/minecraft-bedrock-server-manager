// Previews of building plans. Each plan item is for one structure, and is its only control: "use" and "attack" do what fits the stage.
// Stages: new plan, not placed, placed, locked.
// Runs inside Minecraft.
// The names "bsm_plans:…" are stored in worlds: never change one.
import { BlockPermutation, EntityComponentTypes, EntityDamageCause, EntitySwingSource, Player, system, world } from '@minecraft/server';
import { CustomForm, ObservableBoolean, ObservableNumber, ObservableString } from '@minecraft/server-ui';
// Made by the app: [{ id, name, size, blocks, texture, palette, sections: [{ x, y, z, at, model, sides, data }] }]
import { plans } from './plans.js';

const SECTION = 'bsm_plans:section';
const MARK = 'bsm_plans:mark';
const ITEM = 'bsm_plans:plan';
/** Saved in items: id of the plan, number of the preview. */
const ITEM_PLAN = 'bsm_plans:plan';
const ITEM_PREVIEW = 'bsm_plans:preview';
const SAVED = 'bsm_plans:previews';
const NEXT = 'bsm_plans:next';
/** Blocks per side of a section. */
const SIDE = 16;
/** Numbers in the data of a section; others count from FIRST into the palette. */
const VOID = 0;
const AIR = 1;
const FIRST = 2;
/** Sections further away than this from every player are not shown (in blocks). */
const RANGE = 72;
/** Shown at the same time, all previews together. The nearest come first. */
const MAX_SIDES = 60_000;
const MAX_PREVIEWS = 30;
const MAX_MARKS = 100;
/** How far away a place can be chosen by looking at it. Otherwise it is right in front of the player. */
const REACH = 5;
/** Ticks between two steps while a key is held. */
const PAUSE = 6;
/** Ticks without a step before items are written again. */
const QUIET = 15;
/** Blocks are checked this far around players. */
const CHECK_SIDE = 10;
const CHECK_HEIGHT = 7;

const LAYERS = { all: 0, one: 1 };
/** Values of the property `kind` of a mark. */
const KIND = { wrong: 0, turned: 1 };

const planOf = (preview) => plans.find((p) => p.id === preview.plan);
const pretty = (name) => {
  const text = name.replace(/^.*:/, '').replaceAll('_', ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
};
/** Turns a position around the block where the preview starts. */
const turn = (x, z, yaw) => (yaw === 90 ? [-z, x] : yaw === 180 ? [-x, -z] : yaw === 270 ? [z, -x] : [x, z]);
/** Block in the world → position in the plan. */
function inPlan(preview, { x, y, z }) {
  const [px, pz] = turn(x - preview.x, z - preview.z, (360 - preview.yaw) % 360);
  return { x: px, y: y - preview.y, z: pz };
}
/** Which way a player looks. 0 is south, then clockwise: west, north, east. */
const AHEAD = [[0, 1], [-1, 0], [0, -1], [1, 0]];
const wayOf = (player) => ((Math.round(player.getRotation().y / 90) % 4) + 4) % 4;
/** The ground a preview covers. */
function boxOf(preview) {
  const [w, , d] = planOf(preview).size;
  const [x, z] = turn(w - 1, d - 1, preview.yaw);
  return { minX: preview.x + Math.min(0, x), maxX: preview.x + Math.max(0, x), minZ: preview.z + Math.min(0, z), maxZ: preview.z + Math.max(0, z) };
}
/** Position in the plan → block in the world. */
function inWorld(preview, x, y, z) {
  const [wx, wz] = turn(x, z, preview.yaw);
  return { x: preview.x + wx, y: preview.y + y, z: preview.z + wz };
}

// ---- What the plans say

const decoded = new Map();
/** The numbers of the blocks of a section: at x + z * 16 + y * 256. */
function cellsOf(plan, section) {
  let cells = decoded.get(section);
  if (!cells) {
    cells = new Uint16Array(SIDE ** 3);
    let at = 0;
    for (const run of section.data.split(',')) {
      const [value, times] = run.split('*');
      const end = at + (times ? parseInt(times, 36) : 1);
      cells.fill(parseInt(value, 36), at, end);
      at = end;
    }
    // Large plans would fill the memory.
    if (decoded.size > 200) decoded.clear();
    decoded.set(section, cells);
  }
  return cells;
}

const sectionKeys = new Map();
function cellAt(plan, { x, y, z }) {
  const [sx, sy, sz] = plan.size;
  if (x < 0 || y < 0 || z < 0 || x >= sx || y >= sy || z >= sz) return VOID;
  let keys = sectionKeys.get(plan);
  if (!keys) sectionKeys.set(plan, (keys = new Map(plan.sections.map((s) => [`${s.x},${s.y},${s.z}`, s]))));
  const section = keys.get(`${x - (x % SIDE)},${y - (y % SIDE)},${z - (z % SIDE)}`);
  return section ? cellsOf(plan, section)[(x % SIDE) + (z % SIDE) * SIDE + (y % SIDE) * SIDE * SIDE] : VOID;
}

/** Whether a layer of the plan is shown now. */
function layerShown({ mode, layer }, y) {
  return mode === LAYERS.all || y === layer;
}

// ---- Comparing blocks

/** One quarter turn clockwise, for the states that say which way a block looks. */
const cycle = (...values) => Object.fromEntries(values.map((v, i) => [v, values[(i + 1) % values.length]]));
const COMPASS = cycle('north', 'east', 'south', 'west');
const AXIS = cycle('x', 'z');
const STAIRS = cycle(0, 2, 1, 3);
const TURNS = {
  'minecraft:cardinal_direction': COMPASS,
  'minecraft:facing_direction': COMPASS,
  'minecraft:block_face': COMPASS,
  torch_facing_direction: COMPASS,
  facing_direction: cycle(2, 5, 3, 4),
  direction: cycle(0, 1, 2, 3),
  weirdo_direction: STAIRS,
  pillar_axis: AXIS,
  lever_direction: { ...COMPASS, ...cycle('up_north_south', 'up_east_west'), ...cycle('down_north_south', 'down_east_west') },
  coral_direction: cycle(0, 2, 1, 3),
  ground_sign_direction: Object.fromEntries(Array.from({ length: 16 }, (_, i) => [i, (i + 4) % 16])),
};
/** What else a player has to get right. All other states are left out: Minecraft sets them, or they change in use. */
const COMPARED = [...Object.keys(TURNS), 'upside_down_bit', 'minecraft:vertical_half', 'upper_block_bit', 'hanging', 'attachment', 'repeater_delay', 'output_subtract_bit', 'candles', 'cluster_count'];

function turned(name, key, value, yaw) {
  const table = /trapdoor$/.test(name) && key === 'direction' ? STAIRS : TURNS[key];
  if (!table) return value;
  let out = value;
  for (let i = 0; i < yaw / 90; i++) out = table[out] ?? out;
  return out;
}

/** Without what changes while a block is in use. */
const plainName = (name) => name.replace(/^minecraft:/, '').replace(/^(unlit|unpowered|powered|flowing)_/, '').replace(/^lit_(?!pumpkin)/, '');
/** Two slabs in one block: oak_double_slab, double_cut_copper_slab. */
const DOUBLE_SLAB = /double_(?=.*slab$)/;
/** Players build over these without breaking them first. */
const REPLACEABLE = /^(air|water|lava|short_grass|tall_grass|fern|large_fern|dead_?bush|deadbush|seagrass|snow_layer|fire|vine|leaf_litter|.*_dry_grass)$/;

/** 'ok', 'missing', 'wrong', 'turned'; undefined: the plan says nothing about it. */
function judge(plan, cell, yaw, block) {
  if (cell === VOID || cell === AIR) return undefined;
  const have = plainName(block.typeId);
  const { name, states } = plan.palette[cell - FIRST];
  if (name.startsWith('java:')) return undefined;
  const want = plainName(name);
  if (have !== want) {
    if (REPLACEABLE.test(have) || have === want.replace(DOUBLE_SLAB, '')) return 'missing';
    return 'wrong';
  }
  const real = block.permutation.getAllStates();
  // Of the upper half of a door, Minecraft only keeps that it is one; hinges depend on the neighbours.
  const upperDoor = /_door$/.test(want) && states.upper_block_bit === true;
  for (const key of upperDoor ? ['upper_block_bit'] : COMPARED) {
    if (states[key] === undefined || real[key] === undefined) continue;
    const value = turned(name, key, states[key], yaw);
    if (value !== real[key] && !(value === 'top' && real[key] === 'unknown')) return 'turned';
  }
  return 'ok';
}

// ---- Previews: saved in the world. What is shown of them is only there while players are near.

/** [{ n, plan, dim, x, y, z, yaw, mode, layer, by, name, shared, hidden, locked }] */
let previews = [];
/** Numbers are never used again: an old item would be for someone else's structure. */
let nextNumber = 1;
/** n → { sections: Map(section → entity), marks: Map(position → { entity, kind }) } */
const shown = new Map();
const shownOf = (preview) => {
  if (!shown.has(preview.n)) shown.set(preview.n, { sections: new Map(), marks: new Map() });
  return shown.get(preview.n);
};

function save() {
  world.setDynamicProperty(SAVED, JSON.stringify(previews));
  world.setDynamicProperty(NEXT, nextNumber);
}
function load() {
  let all = [];
  try {
    all = JSON.parse(world.getDynamicProperty(SAVED) ?? '[]');
  } catch {
    // Damaged: starts again.
  }
  nextNumber = Math.max(world.getDynamicProperty(NEXT) ?? 1, ...all.map((p) => p.n + 1));
  // Those from before plans had to be locked have a sign, a choice of marks, and one more way to show layers.
  previews = all.filter(planOf).map(({ sign, marks, ...preview }) => ({ ...preview, locked: preview.locked ?? true, mode: preview.mode === LAYERS.one ? LAYERS.one : LAYERS.all }));
}

const remove = (entity) => entity.isValid && entity.remove();
function hide(preview) {
  const own = shown.get(preview.n);
  if (!own) return;
  for (const entity of own.sections.values()) remove(entity);
  for (const { entity } of own.marks.values()) remove(entity);
  shown.delete(preview.n);
}

const maySee = (preview, player) => preview.shared || preview.by === player.id;
/** Players who can see it from where they are. */
const viewersOf = (preview, players) => players.filter((p) => maySee(preview, p) && p.dimension.id === preview.dim);

/** Everyone sees shared previews; of the others, only the owner's device is told to show them. */
function showTo(preview, entity, players) {
  if (preview.shared) return entity.setProperty('bsm_plans:shown', true);
  for (const player of players) if (maySee(preview, player)) player.setPropertyOverrideForEntity(entity, 'bsm_plans:shown', true);
}

function setLayers(preview, section, entity) {
  const clamp = (n) => Math.max(-1, Math.min(SIDE, n - section.y));
  const { mode, layer } = preview;
  entity.setProperty('bsm_plans:from', mode === LAYERS.all ? 0 : clamp(layer));
  entity.setProperty('bsm_plans:to', mode === LAYERS.all ? SIDE : clamp(layer));
}

/** The middle of a place in a section, in the world. */
function spot(preview, section, [ax, ay, az]) {
  const { x, y, z } = inWorld(preview, section.x + ax, section.y + ay, section.z + az);
  return { x: x + 0.5, y: y + 0.5, z: z + 0.5 };
}
const MIDDLE = [(SIDE - 1) / 2, (SIDE - 1) / 2, (SIDE - 1) / 2];
/** Where its entity stands. The plan has no block there: nobody could place it. */
const standOf = (preview, section) => spot(preview, section, section.at);

/** Shows the sections near players, and takes away the others. */
function update() {
  const players = world.getAllPlayers();
  const wanted = [];
  for (const preview of previews) {
    const viewers = viewersOf(preview, players);
    if (!viewers.length || preview.hidden) continue;
    for (const section of planOf(preview).sections) {
      if (!section.model) continue;
      if (preview.mode === LAYERS.one && (section.y > preview.layer || section.y + SIDE <= preview.layer)) continue;
      const at = spot(preview, section, MIDDLE);
      const distance = Math.min(...viewers.map(({ location: p }) => Math.hypot(p.x - at.x, p.y - at.y, p.z - at.z)));
      if (distance <= RANGE) wanted.push({ preview, section, distance });
    }
  }
  wanted.sort((a, b) => a.distance - b.distance);
  let sides = 0;
  const keep = new Set();
  for (const one of wanted) {
    sides += one.section.sides;
    if (sides > MAX_SIDES && keep.size) break;
    keep.add(one);
  }
  const kept = new Map(previews.map((p) => [p.n, new Set()]));
  for (const { preview, section } of keep) kept.get(preview.n).add(section);
  for (const preview of previews) {
    for (const [section, entity] of shownOf(preview).sections) {
      if (entity.isValid && kept.get(preview.n).has(section)) continue;
      remove(entity);
      shownOf(preview).sections.delete(section);
    }
  }
  for (const { preview, section } of keep) {
    const { sections } = shownOf(preview);
    let entity = sections.get(section);
    if (!entity) {
      try {
        entity = world.getDimension(preview.dim).spawnEntity(SECTION, standOf(preview, section));
      } catch {
        // That part of the world is not loaded yet.
        continue;
      }
      entity.setProperty('bsm_plans:model', section.model);
      entity.setProperty('bsm_plans:texture', planOf(preview).texture);
      entity.setProperty('bsm_plans:yaw', preview.yaw);
      setLayers(preview, section, entity);
      sections.set(section, entity);
      showTo(preview, entity, players);
    }
  }
}

/** Moves what is shown to the preview's place. Smoother than making everything new. */
function follow(preview) {
  const { sections } = shownOf(preview);
  for (const [section, entity] of sections) {
    try {
      entity.setProperty('bsm_plans:yaw', preview.yaw);
      entity.teleport(standOf(preview, section));
    } catch {
      // Not loaded.
      remove(entity);
      sections.delete(section);
    }
  }
}

/** Devices forget what was only for them, for example when their player joins again. */
function remind() {
  const players = world.getAllPlayers();
  for (const preview of previews) {
    if (preview.shared) continue;
    const { sections, marks } = shownOf(preview);
    for (const entity of [...sections.values(), ...[...marks.values()].map((m) => m.entity)]) if (entity.isValid) showTo(preview, entity, players);
  }
}

// ---- Marks on wrong blocks

const placeKey = ({ x, y, z }) => `${x},${y},${z}`;
function mark(preview, at, verdict) {
  const { marks } = shownOf(preview);
  const key = placeKey(at);
  const kind = KIND[verdict];
  const old = marks.get(key);
  if (old?.entity.isValid && old.kind === kind) return;
  if (old) {
    remove(old.entity);
    marks.delete(key);
  }
  if (kind === undefined || marks.size >= MAX_MARKS) return;
  try {
    const entity = world.getDimension(preview.dim).spawnEntity(MARK, { x: at.x + 0.5, y: at.y, z: at.z + 0.5 });
    entity.setProperty('bsm_plans:kind', kind);
    showTo(preview, entity, world.getAllPlayers());
    marks.set(key, { entity, kind });
  } catch {
    // Not loaded.
  }
}

/** Before it is locked, its place is not final. */
const checks = (preview) => preview.locked && !preview.hidden;
const blockAt = (dimension, at) => {
  try {
    return dimension.getBlock(at);
  } catch {
    return undefined;
  }
};

/** Goes around the players and marks what is wrong. In small steps, so that the game does not notice. */
function* checkAround() {
  for (const preview of [...previews]) {
    const plan = planOf(preview);
    const viewers = viewersOf(preview, world.getAllPlayers());
    const dimension = world.getDimension(preview.dim);
    const seen = new Set();
    if (checks(preview)) {
      for (const { location } of viewers) {
        const middle = { x: Math.floor(location.x), y: Math.floor(location.y), z: Math.floor(location.z) };
        for (let y = middle.y - CHECK_HEIGHT; y <= middle.y + CHECK_HEIGHT; y++) {
          if (!layerShown(preview, y - preview.y)) continue;
          for (let x = middle.x - CHECK_SIDE; x <= middle.x + CHECK_SIDE; x++) {
            for (let z = middle.z - CHECK_SIDE; z <= middle.z + CHECK_SIDE; z++) {
              const at = { x, y, z };
              const cell = cellAt(plan, inPlan(preview, at));
              if (cell === VOID || seen.has(placeKey(at))) continue;
              seen.add(placeKey(at));
              const block = blockAt(dimension, at);
              // It may have been changed or removed meanwhile.
              if (block && previews.includes(preview)) mark(preview, at, checks(preview) ? judge(plan, cell, preview.yaw, block) : undefined);
            }
            yield;
          }
        }
      }
    }
    // Marks far from everyone.
    for (const [key, { entity }] of [...shownOf(preview).marks]) {
      if (seen.has(key) && entity.isValid) continue;
      remove(entity);
      shownOf(preview).marks.delete(key);
    }
    yield;
  }
}

function* checkForever() {
  try {
    yield* checkAround();
  } catch (err) {
    console.warn(`Building plans: ${err}`);
  }
  system.runTimeout(() => system.runJob(checkForever()), 20);
}

world.afterEvents.playerPlaceBlock.subscribe(({ player, block }) => {
  for (const preview of previews) {
    if (!checks(preview) || preview.dim !== block.dimension.id || !maySee(preview, player)) continue;
    const plan = planOf(preview);
    const at = inPlan(preview, block);
    if (!layerShown(preview, at.y)) continue;
    const cell = cellAt(plan, at);
    const verdict = judge(plan, cell, preview.yaw, block);
    mark(preview, block, verdict);
    if (verdict === 'wrong') player.onScreenDisplay.setActionBar(`§cWrong block. Here goes: ${pretty(plan.palette[cell - FIRST].name)}`);
    if (verdict === 'turned') player.onScreenDisplay.setActionBar('§6Right block, but the wrong way round');
  }
});

// Nothing can be placed where a mark is, so it must not wait for the next check.
world.afterEvents.playerBreakBlock.subscribe(({ block }) => {
  for (const preview of previews) if (preview.dim === block.dimension.id && shown.has(preview.n)) mark(preview, block, undefined);
});

// ---- Progress and materials

/** The item for a block: { id, times }; undefined: none, or counted with its other half. */
function itemOf({ name, states }) {
  if (name.startsWith('java:') || states.upper_block_bit === true || states.head_piece_bit === true) return undefined;
  const times = DOUBLE_SLAB.test(name) ? 2 : 1;
  let id;
  try {
    id = BlockPermutation.resolve(`minecraft:${name}`, states).getItemStack()?.typeId;
  } catch {
    // Named differently in this version.
  }
  return { id: id ?? `minecraft:${plainName(name).replace(DOUBLE_SLAB, '')}`, times };
}

/** n → section → right blocks, when it was last loaded. */
const counted = new Map();
/** `whole`: also layers that are not shown, and with what is known of parts that are not loaded. */
function* count(preview, whole, done) {
  const plan = planOf(preview);
  const dimension = world.getDimension(preview.dim);
  const items = plan.palette.map(itemOf);
  const materials = new Map();
  const total = { blocks: 0, ok: 0, wrong: 0, unknown: 0 };
  if (!counted.has(preview.n)) counted.set(preview.n, new Map());
  const known = counted.get(preview.n);
  for (const section of plan.sections) {
    const before = { ok: total.ok, unknown: total.unknown };
    const cells = cellsOf(plan, section);
    for (let i = 0; i < cells.length; i++) {
      if (i % 32 === 0) yield;
      if (cells[i] < FIRST) continue;
      const y = section.y + Math.floor(i / 256);
      if (!whole && !layerShown(preview, y)) continue;
      total.blocks++;
      const block = blockAt(dimension, inWorld(preview, section.x + (i % SIDE), y, section.z + (Math.floor(i / SIDE) % SIDE)));
      const verdict = block && judge(plan, cells[i], preview.yaw, block);
      if (!block) total.unknown++;
      else if (verdict === 'ok') total.ok++;
      else if (verdict === 'wrong' || verdict === 'turned') total.wrong++;
      const item = items[cells[i] - FIRST];
      if (!item) continue;
      const one = materials.get(item.id) ?? { needed: 0, built: 0 };
      one.needed += item.times;
      if (verdict === 'ok' || verdict === 'turned') one.built += item.times;
      materials.set(item.id, one);
    }
    if (!whole) continue;
    if (total.unknown > before.unknown) total.ok = before.ok + Math.max(known.get(section) ?? 0, total.ok - before.ok);
    else known.set(section, total.ok - before.ok);
  }
  done({ total, materials });
}

/** n → { percent, text } of the whole plan. */
const progress = new Map();
/** Open menus that show the progress: n → texts. */
const watching = new Map();
const progressText = (preview) => progress.get(preview.n)?.text ?? 'Counting blocks…';
const barOf = (percent) => `§a${'|'.repeat(Math.floor(percent / 5))}§7${'|'.repeat(20 - Math.floor(percent / 5))}§r ${percent}%`;
/** Forgets what was counted at another place. */
function recount(preview) {
  counted.delete(preview.n);
  progress.delete(preview.n);
}

function* countForever() {
  try {
    for (const preview of [...previews]) {
      if (!preview.locked || !viewersOf(preview, world.getAllPlayers()).length) continue;
      const { x, y, z, yaw, dim } = preview;
      let total;
      yield* count(preview, true, (result) => (total = result.total));
      // Moved or removed meanwhile.
      if (!previews.includes(preview) || !preview.locked || x !== preview.x || y !== preview.y || z !== preview.z || yaw !== preview.yaw || dim !== preview.dim) {
        counted.delete(preview.n);
        continue;
      }
      const percent = total.blocks ? Math.floor((total.ok / total.blocks) * 100) : 100;
      progress.set(preview.n, { percent, text: `${barOf(percent)} built (${total.ok} of ${total.blocks} blocks)` });
      for (const text of watching.get(preview.n) ?? []) text.setData(progressText(preview));
    }
  } catch (err) {
    console.warn(`Building plans: ${err}`);
  }
  system.runTimeout(() => system.runJob(countForever()), 100);
}

function inventoryOf(player) {
  const container = inventory(player);
  const has = new Map();
  for (let i = 0; i < (container?.size ?? 0); i++) {
    const item = container.getItem(i);
    if (item) has.set(item.typeId, (has.get(item.typeId) ?? 0) + item.amount);
  }
  return has;
}

/** Shows a form that `build` fills, until the player closes it or `choose` is called. Returns what was chosen, or undefined. */
async function ask(player, title, build) {
  let chosen;
  const form = new CustomForm(player, title);
  build(form, (value) => {
    chosen = value;
    if (form.isShowing()) form.close();
  });
  await form.closeButton().show();
  return chosen;
}

async function materialsForm(player, preview) {
  player.onScreenDisplay.setActionBar('Counting blocks…');
  const { total, materials } = await new Promise((resolve) => system.runJob(count(preview, false, resolve)));
  if (!player.isValid) return;
  const has = inventoryOf(player);
  const lines = [...materials]
    .map(([id, { needed, built }]) => ({ id, needed, left: needed - built, has: has.get(id) ?? 0 }))
    .sort((a, b) => b.left - a.left);
  const texts = lines.map(({ id, needed, left, has: own }) => {
    // Green: built. White: enough in the inventory. Orange: some. Red: none.
    const colour = left <= 0 ? '§a' : own >= left ? '§f' : own > 0 ? '§6' : '§c';
    return `${colour}${left > 0 ? left : needed}x ${pretty(id)}§r`;
  });
  const share = total.blocks ? Math.floor((total.ok / total.blocks) * 100) : 100;
  const head = [`${preview.mode === LAYERS.all ? 'Whole structure' : layerText(preview)}: ${share}% built (${total.ok} of ${total.blocks} blocks)`];
  if (total.wrong) head.push(`§c${total.wrong} blocks are wrong§r`);
  if (total.unknown) head.push(`§6${total.unknown} blocks are too far away to be checked§r`);
  return ask(player, 'Materials', (form, choose) => {
    for (const text of head) form.label(text);
    form.divider();
    for (const text of texts) form.label(text);
    form.divider().button('Back', () => choose('back'));
  });
}

// ---- The plan in the hand: which structure it is for, and what stands on it

const DIMENSIONS = { 'minecraft:overworld': 'Overworld', 'minecraft:nether': 'Nether', 'minecraft:the_end': 'The End' };
const COLOURS = { free: '§a', placed: '§6', locked: '§9' };
/** Where a preview is, for players: its lowest corner. */
function placeText(preview) {
  const { minX, minZ } = boxOf(preview);
  return `${minX}, ${preview.y}, ${minZ}`;
}
const layerText = (preview) => (preview.mode === LAYERS.all ? 'Whole structure' : `Layer ${preview.layer + 1} of ${planOf(preview).size[1]}`);

const inventory = (player) => player.getComponent(EntityComponentTypes.Inventory)?.container;
const isPlan = (item) => item?.typeId === ITEM;
const heldItem = (player) => inventory(player)?.getItem(player.selectedSlotIndex);

/** What an item is for. No plan: a new one. No preview: not placed, or taken away by someone else. */
function readItem(player, item) {
  const plan = plans.find((p) => p.id === item.getDynamicProperty(ITEM_PLAN));
  const n = item.getDynamicProperty(ITEM_PREVIEW);
  const preview = plan && previews.find((p) => p.n === n && p.plan === plan.id && maySee(p, player));
  return { plan, preview };
}

/** Name and lore of an item. */
function describe(plan, preview) {
  if (!plan) return { name: undefined, lore: [] };
  const name = `§r${COLOURS[!preview ? 'free' : preview.locked ? 'locked' : 'placed']}${plan.name}`;
  if (!preview) return { name, lore: ['§r§7Not placed'] };
  const lines = [`Position ${placeText(preview)}`, DIMENSIONS[preview.dim] ?? preview.dim, `Turned ${preview.yaw}°`, preview.locked ? 'Locked' : 'Not locked'];
  if (preview.locked) {
    lines.push(layerText(preview));
    if (preview.hidden) lines.push('Hidden');
    const known = progress.get(preview.n);
    lines.push(known ? `${known.percent}% built` : 'Counting blocks…');
  }
  return { name, lore: lines.map((line) => `§r§7${line}`) };
}

/** Writes only what changed: in the hand, each change looks as if the item was taken out again. */
function writeItem(player, slot, item) {
  const { plan, preview } = readItem(player, item);
  const { name, lore } = describe(plan, preview);
  if (item.nameTag === name && JSON.stringify(item.getLore()) === JSON.stringify(lore)) return;
  item.nameTag = name;
  item.setLore(lore);
  inventory(player).setItem(slot, item);
}

function describeItems(player) {
  const container = inventory(player);
  for (let slot = 0; slot < (container?.size ?? 0); slot++) {
    const item = container.getItem(slot);
    if (isPlan(item)) writeItem(player, slot, item);
  }
}

/** Makes the item in a slot the plan for a structure, unless it is another item by now. */
function assign(player, slot, before, plan, preview) {
  const item = inventory(player)?.getItem(slot);
  if (!isPlan(item) || [ITEM_PLAN, ITEM_PREVIEW].some((key) => item.getDynamicProperty(key) !== before.getDynamicProperty(key))) return false;
  item.setDynamicProperty(ITEM_PLAN, plan.id);
  item.setDynamicProperty(ITEM_PREVIEW, preview?.n);
  const { name, lore } = describe(plan, preview);
  item.nameTag = name;
  item.setLore(lore);
  inventory(player).setItem(slot, item);
  return true;
}

// ---- Stage 1: a new plan. Choosing what it is for

async function chooseForm(player, slot, item) {
  const placed = previews.filter((p) => maySee(p, player));
  const chosen = await ask(player, 'New Plan', (form, choose) => {
    if (placed.length) {
      form.label('Already in this world');
      for (const preview of placed) form.button(`${planOf(preview).name} at ${placeText(preview)} (${DIMENSIONS[preview.dim] ?? preview.dim})`, () => choose({ preview }));
      form.divider();
    }
    if (plans.length) form.label('A new structure');
    else form.label('There are no structures yet. They are added on the web page of this server.');
    for (const plan of plans) form.button(`${plan.name} (${plan.size.join(' x ')})`, () => choose({ plan }));
  });
  if (!chosen || !player.isValid) return;
  const { preview } = chosen;
  if (preview && !(previews.includes(preview) && maySee(preview, player))) return;
  assign(player, slot, item, chosen.plan ?? planOf(preview), preview);
}

// ---- Stage 2: a plan that is not placed. It appears where the player looks

/** With the middle of its nearest edge at this block, behind it as the player sees it. */
function putAt(preview, { x, y, z }, way) {
  const { minX, maxX, minZ, maxZ } = boxOf(preview);
  const [dx, dz] = AHEAD[way];
  preview.x += x - (dx ? (dx > 0 ? minX : maxX) : Math.floor((minX + maxX) / 2));
  preview.z += z - (dz ? (dz > 0 ? minZ : maxZ) : Math.floor((minZ + maxZ) / 2));
  preview.y = y;
}

function place(player, slot, item, plan) {
  if (previews.length >= MAX_PREVIEWS) return player.sendMessage('There are too many structures in this world. Remove one first.');
  const way = wayOf(player);
  const [dx, dz] = AHEAD[way];
  const { location: at } = player;
  let target = { x: Math.floor(at.x) + dx, y: Math.floor(at.y), z: Math.floor(at.z) + dz };
  const hit = player.getBlockFromViewDirection({ maxDistance: REACH, includePassableBlocks: false });
  if (hit) {
    const [x, y, z] = FACES[hit.face];
    target = { x: hit.block.x + x, y: hit.block.y + y, z: hit.block.z + z };
  }
  const preview = { n: nextNumber, plan: plan.id, dim: player.dimension.id, x: 0, y: 0, z: 0, yaw: 0, mode: LAYERS.all, layer: 0, by: player.id, name: player.name, shared: false, hidden: false, locked: false };
  putAt(preview, target, way);
  if (!assign(player, slot, item, plan, preview)) return;
  nextNumber++;
  previews.push(preview);
  save();
  update();
}

// ---- Stage 3: placed. It can be moved and turned until it is locked

/** A quarter turn around its middle. */
function turnAround(preview) {
  const before = boxOf(preview);
  preview.yaw = (preview.yaw + 90) % 360;
  const after = boxOf(preview);
  // Half blocks go one way and then back, or it would wander off.
  const whole = preview.yaw % 180 ? Math.floor : Math.ceil;
  preview.x += whole((before.minX + before.maxX - after.minX - after.maxX) / 2);
  preview.z += whole((before.minZ + before.maxZ - after.minZ - after.maxZ) / 2);
}

function moved(preview) {
  follow(preview);
  save();
  update();
}

/** One block the way the player looks. */
function step(player, preview) {
  const { x: pitch } = player.getRotation();
  if (Math.abs(pitch) > 45) preview.y += pitch > 0 ? -1 : 1;
  else {
    const [dx, dz] = AHEAD[wayOf(player)];
    preview.x += dx;
    preview.z += dz;
  }
  moved(preview);
}

async function placedForm(player, preview) {
  // Others can change a shared one meanwhile.
  const isOpen = () => previews.includes(preview) && !preview.locked;
  const action = await ask(player, planOf(preview).name, (form, choose) => {
    form.button('Turn by 90°', () => {
      if (!isOpen()) return;
      turnAround(preview);
      moved(preview);
    });
    form.button('Lock in place', () => choose('lock')).divider().button('Remove', () => choose('remove'));
  });
  if (!isOpen()) return;
  if (action === 'remove') takeAway(preview);
  if (action === 'lock') {
    preview.locked = true;
    recount(preview);
    save();
  }
}

// ---- Stage 4: locked. For building: layers, materials, progress

function layersChanged(preview) {
  for (const [section, entity] of shownOf(preview).sections) if (entity.isValid) setLayers(preview, section, entity);
  save();
  update();
}

/** The next layer the way the player looks. After the last one, the whole structure is shown, and then the first one again. */
function nextLayer(player, preview) {
  const up = player.getRotation().x < 0;
  const top = planOf(preview).size[1] - 1;
  if (preview.mode === LAYERS.all) {
    preview.mode = LAYERS.one;
    preview.layer = up ? 0 : top;
  } else if (preview.layer === (up ? top : 0)) preview.mode = LAYERS.all;
  else preview.layer += up ? 1 : -1;
  layersChanged(preview);
}

function changed(preview) {
  // It appears again at once, for the right players.
  hide(preview);
  save();
  update();
}

function takeAway(preview) {
  hide(preview);
  recount(preview);
  previews = previews.filter((p) => p !== preview);
  save();
}

function unlock(preview) {
  preview.locked = false;
  preview.hidden = false;
  preview.mode = LAYERS.all;
  recount(preview);
  changed(preview);
}

async function lockedForm(player, preview) {
  const writable = { clientWritable: true };
  const isOpen = () => previews.includes(preview) && preview.locked && maySee(preview, player);
  const ifOpen = (work) => (value) => {
    if (isOpen()) work(value);
  };
  while (isOpen()) {
    const built = new ObservableString(progressText(preview));
    const visible = new ObservableBoolean(!preview.hidden, writable);
    const viewers = new ObservableNumber(preview.shared ? 1 : 0, writable);
    visible.subscribe(ifOpen((value) => {
      preview.hidden = !value;
      save();
      update();
    }));
    viewers.subscribe(ifOpen((value) => {
      preview.shared = value === 1;
      changed(preview);
    }));
    if (!watching.has(preview.n)) watching.set(preview.n, new Set());
    watching.get(preview.n).add(built);
    let action;
    try {
      action = await ask(player, planOf(preview).name, (form, choose) => {
        form.label(built).button('Materials', () => choose('materials')).divider();
        form.toggle('Show the structure', visible);
        if (preview.by === player.id) form.dropdown('Who sees it', viewers, [{ label: 'Only me', value: 0 }, { label: 'Everyone', value: 1 }]);
        else form.label(`Shared by ${preview.name}`);
        form.divider().button('Unlock', () => choose('unlock')).button('Remove', () => choose('remove'));
      });
    } finally {
      watching.get(preview.n)?.delete(built);
    }
    if (!isOpen()) return;
    if (action === 'remove') return takeAway(preview);
    if (action === 'unlock') return unlock(preview);
    if (action !== 'materials' || (await materialsForm(player, preview)) !== 'back') return;
  }
}

// ---- The two keys

/** Players with an open menu. */
const busy = new Set();
/** Player id → when the item was last used, and when attack last did something. */
const used = new Map();
const stepped = new Map();

function use(player) {
  const { id } = player;
  // Using it on a block arrives twice, and again and again while the key is held.
  const last = used.get(id) ?? -PAUSE;
  used.set(id, system.currentTick);
  if (busy.has(id) || system.currentTick - last < PAUSE) return;
  busy.add(id);
  system.runTimeout(async () => {
    try {
      const slot = player.selectedSlotIndex;
      const item = heldItem(player);
      if (!isPlan(item)) return;
      const { plan, preview } = readItem(player, item);
      if (!plan) await chooseForm(player, slot, item);
      else if (!preview) place(player, slot, item, plan);
      else if (preview.locked) await lockedForm(player, preview);
      else await placedForm(player, preview);
      if (player.isValid) describeItems(player);
    } catch (err) {
      // For example, the player left meanwhile.
      console.warn(`Building plans: ${err}`);
    } finally {
      busy.delete(id);
    }
  }, 2);
}

function attack(player) {
  const { id } = player;
  // One click can arrive as more than one event. While the key is held, they go on.
  if (busy.has(id) || system.currentTick - (stepped.get(id) ?? -PAUSE) < PAUSE) return;
  const item = heldItem(player);
  if (!isPlan(item)) return;
  const { preview } = readItem(player, item);
  if (!preview) return;
  stepped.set(id, system.currentTick);
  if (preview.dim !== player.dimension.id) return player.onScreenDisplay.setActionBar(`This structure is in another dimension: ${DIMENSIONS[preview.dim] ?? preview.dim}`);
  if (!preview.locked) return step(player, preview);
  if (preview.hidden) return player.onScreenDisplay.setActionBar('This structure is hidden. Use the plan to show it.');
  nextLayer(player, preview);
}

const FACES = { Up: [0, 1, 0], Down: [0, -1, 0], North: [0, 0, -1], South: [0, 0, 1], West: [-1, 0, 0], East: [1, 0, 0] };
system.beforeEvents.startup.subscribe(({ itemComponentRegistry }) => {
  itemComponentRegistry.registerCustomComponent('bsm_plans:open', {
    onUseOn({ source }) {
      if (source instanceof Player) use(source);
    },
    onUse({ source }) {
      use(source);
    },
  });
});

world.afterEvents.playerSwingStart.subscribe(({ player, swingSource }) => {
  if (swingSource === EntitySwingSource.Attack || swingSource === EntitySwingSource.Mine) attack(player);
});
world.afterEvents.entityHitBlock.subscribe(({ damagingEntity }) => {
  if (damagingEntity instanceof Player) attack(damagingEntity);
});
// A plan is no tool and no weapon.
world.beforeEvents.playerBreakBlock.subscribe((event) => {
  if (isPlan(event.itemStack)) event.cancel = true;
});
world.beforeEvents.entityHurt.subscribe((event) => {
  const { damagingEntity, cause } = event.damageSource;
  if (cause === EntityDamageCause.entityAttack && damagingEntity instanceof Player && isPlan(heldItem(damagingEntity))) event.cancel = true;
});
world.afterEvents.playerLeave.subscribe(({ playerId }) => {
  busy.delete(playerId);
  used.delete(playerId);
  stepped.delete(playerId);
});

/** Not while a player moves something: it would only be in the way of the next step. */
function describeAll() {
  for (const player of world.getAllPlayers()) if (system.currentTick - (stepped.get(player.id) ?? -QUIET) >= QUIET) describeItems(player);
}

world.afterEvents.worldLoad.subscribe(() => {
  load();
  save();
  const safely = (work) => () => {
    try {
      work();
    } catch (err) {
      console.warn(`Building plans: ${err}`);
    }
  };
  system.runInterval(safely(update), 20);
  system.runInterval(safely(describeAll), 10);
  system.runInterval(safely(remind), 100);
  system.runJob(checkForever());
  system.runJob(countForever());
});
