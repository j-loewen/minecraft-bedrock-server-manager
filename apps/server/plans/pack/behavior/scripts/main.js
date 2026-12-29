// Previews of building plans. In stages: choose a plan, find its place, and build it with the help of the sign in front.
// Runs inside Minecraft.
// The names "bsm_plans:…" are stored in worlds: never change one.
import { BlockPermutation, EntityComponentTypes, Player, system, world } from '@minecraft/server';
import { CustomForm, ObservableBoolean, ObservableNumber, ObservableString } from '@minecraft/server-ui';
// Made by the app: [{ id, name, size, blocks, texture, palette, sections: [{ x, y, z, model, sides, data }] }]
import { plans } from './plans.js';

const SECTION = 'bsm_plans:section';
const MARK = 'bsm_plans:mark';
/** Stands in front of a placed preview: opens its menu and shows the progress. */
const SIGN = 'bsm_plans:sign';
const ITEM = 'bsm_plans:plan';
const SAVED = 'bsm_plans:previews';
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
/** How far away a place can be chosen by looking at it. */
const LOOK = 64;
/** Blocks are checked this far around players. */
const CHECK_SIDE = 10;
const CHECK_HEIGHT = 7;

const LAYERS = { all: 0, one: 1, upTo: 2 };
const MARKS = ['Nothing', 'Wrong blocks', 'Wrong blocks, and blocks that are too many'];
/** Values of the property `kind` of a mark. */
const KIND = { wrong: 0, turned: 1, extra: 2 };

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
  return mode === LAYERS.all || (mode === LAYERS.one ? y === layer : y <= layer);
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

/** 'ok', 'missing', 'wrong', 'turned', 'extra'; undefined: the plan says nothing about it. */
function judge(plan, cell, yaw, block) {
  if (cell === VOID) return undefined;
  const have = plainName(block.typeId);
  if (cell === AIR) return REPLACEABLE.test(have) ? 'ok' : 'extra';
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

/** [{ n, plan, dim, x, y, z, yaw, mode, layer, by, name, shared, marks, hidden, sign: { x, y, z, yaw } }] */
let previews = [];
/** Previews that a player is finding a place for: player id → { preview, before, sneaking }. `before`: where it was, if it had a place. */
const drafts = new Map();
const draftOf = (preview) => [...drafts.values()].find((d) => d.preview === preview);
/** n → { sections: Map(section → entity), marks: Map(position → { entity, kind }), sign: entity } */
const shown = new Map();
const shownOf = (preview) => {
  if (!shown.has(preview.n)) shown.set(preview.n, { sections: new Map(), marks: new Map() });
  return shown.get(preview.n);
};

/** What has no place yet is not saved. */
const save = () =>
  world.setDynamicProperty(SAVED, JSON.stringify(previews.flatMap((preview) => {
    const draft = draftOf(preview);
    if (!draft) return [preview];
    return draft.before ? [{ ...preview, ...draft.before }] : [];
  })));
function load() {
  try {
    previews = JSON.parse(world.getDynamicProperty(SAVED) ?? '[]').filter(planOf);
  } catch {
    previews = [];
  }
}

const remove = (entity) => entity.isValid && entity.remove();
function hide(preview) {
  const own = shown.get(preview.n);
  if (!own) return;
  for (const entity of own.sections.values()) remove(entity);
  for (const { entity } of own.marks.values()) remove(entity);
  if (own.sign) remove(own.sign);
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
  entity.setProperty('bsm_plans:from', mode === LAYERS.one ? clamp(layer) : 0);
  entity.setProperty('bsm_plans:to', mode === LAYERS.all ? SIDE : clamp(layer));
}

/** The middle of a section in the world, at its lower end. */
function middleOf(preview, section) {
  const [x, z] = turn(section.x + (SIDE - 1) / 2, section.z + (SIDE - 1) / 2, preview.yaw);
  return { x: preview.x + 0.5 + x, y: preview.y + section.y, z: preview.z + 0.5 + z };
}

/** Shows the sections near players, and takes away the others. */
function update() {
  const players = world.getAllPlayers();
  const wanted = [];
  for (const preview of previews) {
    const viewers = viewersOf(preview, players);
    if (!viewers.length || preview.hidden) continue;
    for (const section of planOf(preview).sections) {
      if (!section.model) continue;
      if (preview.mode !== LAYERS.all && section.y > preview.layer) continue;
      if (preview.mode === LAYERS.one && section.y + SIDE <= preview.layer) continue;
      const at = middleOf(preview, section);
      const distance = Math.min(...viewers.map(({ location: p }) => Math.hypot(p.x - at.x, p.y - at.y - SIDE / 2, p.z - at.z)));
      if (distance <= RANGE) wanted.push({ preview, section, at, distance });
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
  for (const { preview, section, at } of keep) {
    const { sections } = shownOf(preview);
    let entity = sections.get(section);
    if (!entity) {
      try {
        entity = world.getDimension(preview.dim).spawnEntity(SECTION, at);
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
  updateSigns(players);
}

/** The first place in front of the preview, as seen when it was placed, that is free and has ground below. */
function findSign(preview, way) {
  const { minX, maxX, minZ, maxZ } = boxOf(preview);
  const [dx, dz] = AHEAD[way];
  const x = dx ? (dx > 0 ? minX - 1 : maxX + 1) : Math.floor((minX + maxX) / 2);
  const z = dz ? (dz > 0 ? minZ - 1 : maxZ + 1) : Math.floor((minZ + maxZ) / 2);
  const dimension = world.getDimension(preview.dim);
  const free = (y) => {
    const block = blockAt(dimension, { x, y, z });
    return block && REPLACEABLE.test(plainName(block.typeId));
  };
  let { y } = preview;
  if (!blockAt(dimension, { x, y, z })) return undefined;
  for (let i = 0; i < 16 && !free(y); i++) y++;
  for (let i = 0; i < 16 && free(y - 1); i++) y--;
  return { x, y, z, yaw: way * 90 };
}

function updateSigns(players) {
  for (const preview of previews) {
    const own = shownOf(preview);
    const viewers = draftOf(preview) ? [] : viewersOf(preview, players);
    // Previews from before there were signs.
    if (viewers.length && !preview.sign) {
      preview.sign = findSign(preview, 0);
      if (preview.sign) save();
    }
    const { sign } = preview;
    if (!sign || !viewers.some(({ location: p }) => Math.hypot(p.x - sign.x, p.y - sign.y, p.z - sign.z) <= RANGE)) {
      if (own.sign) remove(own.sign);
      own.sign = undefined;
    } else if (!own.sign?.isValid) {
      try {
        own.sign = world.getDimension(preview.dim).spawnEntity(SIGN, { x: sign.x + 0.5, y: sign.y, z: sign.z + 0.5 });
      } catch {
        // Not loaded.
        continue;
      }
      own.sign.setProperty('bsm_plans:yaw', sign.yaw);
      own.sign.setProperty('bsm_plans:progress', progress.get(preview.n)?.percent ?? 0);
      showTo(preview, own.sign, players);
    }
  }
}

/** Moves what is shown to the preview's place. Smoother than making everything new. */
function follow(preview) {
  const { sections } = shownOf(preview);
  for (const [section, entity] of sections) {
    try {
      entity.setProperty('bsm_plans:yaw', preview.yaw);
      entity.teleport(middleOf(preview, section));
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
    const { sections, marks, sign } = shownOf(preview);
    for (const entity of [...sections.values(), ...[...marks.values()].map((m) => m.entity), sign]) if (entity?.isValid) showTo(preview, entity, players);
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

/** What to mark for the preview's setting. */
const checks = (preview) => preview.marks > 0 && !preview.hidden && !draftOf(preview);
const marked = (preview, verdict) => (!checks(preview) || (verdict === 'extra' && preview.marks < 2) ? undefined : verdict);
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
              if (block && previews.includes(preview)) mark(preview, at, marked(preview, judge(plan, cell, preview.yaw, block)));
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
    mark(preview, block, marked(preview, verdict));
    if (verdict === 'wrong') player.onScreenDisplay.setActionBar(`§cWrong block. Here goes: ${pretty(plan.palette[cell - FIRST].name)}`);
    if (verdict === 'turned') player.onScreenDisplay.setActionBar('§6Right block, but the wrong way round');
  }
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
      if (draftOf(preview) || !viewersOf(preview, world.getAllPlayers()).length) continue;
      const { x, y, z, yaw, dim } = preview;
      let total;
      yield* count(preview, true, (result) => (total = result.total));
      // Moved or removed meanwhile.
      if (!previews.includes(preview) || draftOf(preview) || x !== preview.x || y !== preview.y || z !== preview.z || yaw !== preview.yaw || dim !== preview.dim) {
        counted.delete(preview.n);
        continue;
      }
      const percent = total.blocks ? Math.floor((total.ok / total.blocks) * 100) : 100;
      progress.set(preview.n, { percent, text: `${barOf(percent)} built (${total.ok} of ${total.blocks} blocks)` });
      const { sign } = shownOf(preview);
      if (sign?.isValid) sign.setProperty('bsm_plans:progress', percent);
      for (const text of watching.get(preview.n) ?? []) text.setData(progressText(preview));
    }
  } catch (err) {
    console.warn(`Building plans: ${err}`);
  }
  system.runTimeout(() => system.runJob(countForever()), 100);
}

function inventoryOf(player) {
  const container = player.getComponent(EntityComponentTypes.Inventory)?.container;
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
    if (left <= 0) return `§a${pretty(id)}: all ${needed} are built§r`;
    return `${own >= left ? '§a' : '§c'}${pretty(id)}: ${left} of ${needed} to go, you have ${own}§r`;
  });
  const share = total.blocks ? Math.floor((total.ok / total.blocks) * 100) : 100;
  const head = [`${preview.mode === LAYERS.all ? 'Whole plan' : 'Layers that are shown'}: ${share}% built (${total.ok} of ${total.blocks} blocks)`];
  if (total.wrong) head.push(`§c${total.wrong} blocks are wrong§r`);
  if (total.unknown) head.push(`§6${total.unknown} blocks are too far away to be checked§r`);
  return ask(player, 'Materials', (form, choose) => {
    for (const text of head) form.label(text);
    form.divider();
    for (const text of texts) form.label(text);
    form.divider().button('Back', () => choose('back'));
  });
}

// ---- Stage 3: the sign of a placed preview, and its menu

function changed(preview) {
  // It appears again at once, for the right players.
  hide(preview);
  save();
  update();
}

function takeAway(preview) {
  hide(preview);
  recount(preview);
  for (const [id, draft] of drafts) if (draft.preview === preview) drafts.delete(id);
  previews = previews.filter((p) => p !== preview);
  save();
}

/** For building with a placed preview. What the player changes is shown at once. */
async function previewForm(player, preview) {
  const plan = planOf(preview);
  const top = plan.size[1];
  const writable = { clientWritable: true };
  // Others can change or remove a shared preview meanwhile.
  const ifThere = (work) => (value) => {
    if (previews.includes(preview)) work(value);
  };
  for (;;) {
    const built = new ObservableString(progressText(preview));
    const visible = new ObservableBoolean(!preview.hidden, writable);
    const shared = new ObservableBoolean(preview.shared, writable);
    const mode = new ObservableNumber(preview.mode, writable);
    const layer = new ObservableNumber(preview.layer + 1, writable);
    const oneLayer = new ObservableBoolean(preview.mode !== LAYERS.all);
    const marks = new ObservableNumber(preview.marks, writable);

    const layersChanged = () => {
      for (const [section, entity] of shownOf(preview).sections) if (entity.isValid) setLayers(preview, section, entity);
      save();
      update();
    };
    visible.subscribe(ifThere((value) => {
      preview.hidden = !value;
      save();
      update();
    }));
    shared.subscribe(ifThere((value) => {
      preview.shared = value;
      changed(preview);
    }));
    mode.subscribe(ifThere((value) => {
      preview.mode = value;
      oneLayer.setData(value !== LAYERS.all);
      layersChanged();
    }));
    layer.subscribe(ifThere((value) => {
      preview.layer = Math.min(top, Math.max(1, Math.round(value))) - 1;
      layersChanged();
    }));
    marks.subscribe(ifThere((value) => {
      preview.marks = value;
      save();
    }));
    const oneUp = (by) => () => layer.setData(Math.min(top, Math.max(1, Math.round(layer.getData()) + by)));

    if (!watching.has(preview.n)) watching.set(preview.n, new Set());
    watching.get(preview.n).add(built);
    let action;
    try {
      action = await ask(player, plan.name, (form, choose) => {
        form.label(built);
        form.button('Materials', () => choose('materials'));
        form.divider().toggle('Show the preview', visible);
        if (preview.by === player.id) form.toggle('Everyone sees it', shared);
        else form.label(`Shared by ${preview.name}`);
        if (top > 1) {
          form.dropdown('Layers', mode, [
            { label: 'All layers', value: LAYERS.all },
            { label: 'Only one layer', value: LAYERS.one },
            { label: 'Everything up to a layer', value: LAYERS.upTo },
          ]);
          form.slider('Layer', layer, 1, top, { step: 1, visible: oneLayer });
          form.multiButtonRow([{ label: 'Layer down', onClick: oneUp(-1) }, { label: 'Layer up', onClick: oneUp(1) }], { visible: oneLayer });
        }
        form.dropdown('Mark near me', marks, MARKS.map((label, value) => ({ label, value })));
        form.divider().button('Find another place', () => choose('move')).button('Remove', () => choose('remove'));
      });
    } finally {
      watching.get(preview.n).delete(built);
    }
    if (!previews.includes(preview)) return;
    if (action === 'remove') return takeAway(preview);
    if (action === 'move') return startDraft(player, preview);
    if (action !== 'materials' || (await materialsForm(player, preview)) !== 'back' || !previews.includes(preview)) return;
  }
}

/** The name of the plan whose sign a player looks at. */
function nameSigns() {
  for (const player of world.getAllPlayers()) {
    const [hit] = player.getEntitiesFromViewDirection({ maxDistance: 8, type: SIGN });
    const preview = hit && previewOfSign(hit.entity);
    if (preview && maySee(preview, player)) player.onScreenDisplay.setActionBar(`${planOf(preview).name}  ${barOf(progress.get(preview.n)?.percent ?? 0)}`);
  }
}
const previewOfSign = (entity) => previews.find((p) => shown.get(p.n)?.sign?.id === entity.id);

// ---- Stage 2: finding the place. The preview goes where the player looks.

function startDraft(player, preview, isNew = false) {
  if (draftOf(preview)) return player.sendMessage('Someone else is moving it.');
  // Only one at a time.
  cancelDraft(player.id);
  const { dim, x, y, z, yaw, sign, hidden } = preview;
  hide(preview);
  recount(preview);
  drafts.set(player.id, { preview, before: isNew ? undefined : { dim, x, y, z, yaw, sign, hidden }, sneaking: player.isSneaking });
  preview.hidden = false;
  if (isNew) {
    // For when the player looks into the sky.
    const [dx, dz] = AHEAD[wayOf(player)];
    const { location: at } = player;
    putAt(preview, { x: Math.floor(at.x) + dx * 3, y: Math.floor(at.y), z: Math.floor(at.z) + dz * 3 }, wayOf(player));
  }
  followLook();
  update();
}

/** Back to where it was, or gone. */
function cancelDraft(id) {
  const draft = drafts.get(id);
  if (!draft) return;
  drafts.delete(id);
  if (!draft.before) return takeAway(draft.preview);
  Object.assign(draft.preview, draft.before);
  changed(draft.preview);
}

function finishDraft(player, { preview }) {
  drafts.delete(player.id);
  preview.sign = findSign(preview, wayOf(player));
  changed(preview);
  player.sendMessage('Placed. Tap the sign in front of it for layers, materials and progress.');
}

/** With the middle of its nearest edge at this block, behind it as the player sees it. */
function putAt(preview, { x, y, z }, way) {
  const { minX, maxX, minZ, maxZ } = boxOf(preview);
  const [dx, dz] = AHEAD[way];
  preview.x += x - (dx ? (dx > 0 ? minX : maxX) : Math.floor((minX + maxX) / 2));
  preview.z += z - (dz ? (dz > 0 ? minZ : maxZ) : Math.floor((minZ + maxZ) / 2));
  preview.y = y;
}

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

function holdsPlan(player) {
  const container = player.getComponent(EntityComponentTypes.Inventory)?.container;
  return container?.getItem(player.selectedSlotIndex)?.typeId === ITEM;
}

function followLook() {
  for (const player of world.getAllPlayers()) {
    const draft = drafts.get(player.id);
    // With the menu open it stays, for the small steps there.
    if (!draft || adjusting.has(player.id)) continue;
    if (!holdsPlan(player)) {
      player.onScreenDisplay.setActionBar('Take the Building Plan in your hand to go on');
      continue;
    }
    const { preview } = draft;
    const old = { ...preview };
    if (player.isSneaking && !draft.sneaking) preview.yaw = (preview.yaw + 90) % 360;
    draft.sneaking = player.isSneaking;
    const hit = player.getBlockFromViewDirection({ maxDistance: LOOK, includePassableBlocks: false });
    if (hit) {
      const [x, y, z] = FACES[hit.face];
      putAt(preview, { x: hit.block.x + x, y: hit.block.y + y, z: hit.block.z + z }, wayOf(player));
    }
    if (preview.dim !== player.dimension.id) {
      preview.dim = player.dimension.id;
      hide(preview);
      update();
    } else if (['x', 'y', 'z', 'yaw'].some((key) => old[key] !== preview[key])) follow(preview);
    player.onScreenDisplay.setActionBar('Look where it should go. §eSneak§r: turn it. §eUse the plan§r: this is the place');
  }
}

/** Players with the menu for small steps open. */
const adjusting = new Set();
async function adjustForm(player, draft) {
  const { preview } = draft;
  const steps = new ObservableNumber(1, { clientWritable: true });
  const move = (work) => () => {
    if (drafts.get(player.id) !== draft) return;
    work(Math.max(1, Math.round(steps.getData())));
    follow(preview);
    update();
  };
  /** `turns`: quarter turns clockwise from where the player looks. */
  const go = (turns) => move((blocks) => {
    const [x, z] = AHEAD[(wayOf(player) + turns) % 4];
    preview.x += x * blocks;
    preview.z += z * blocks;
  });
  adjusting.add(player.id);
  try {
    const action = await ask(player, planOf(preview).name, (form, choose) => {
      form.button('Place it here', () => choose('place')).divider();
      form.multiButtonRow([{ label: 'Left', onClick: go(3) }, { label: 'Forward', onClick: go(0) }, { label: 'Right', onClick: go(1) }]);
      form.multiButtonRow([
        { label: 'Down', onClick: move((blocks) => (preview.y -= blocks)) },
        { label: 'Back', onClick: go(2) },
        { label: 'Up', onClick: move((blocks) => (preview.y += blocks)) },
      ]);
      form.slider('Blocks per step', steps, 1, 16, { step: 1 });
      form.button('Turn', move(() => turnAround(preview)));
      form.divider().button('Keep looking for a place', () => choose('look')).button('Cancel', () => choose('cancel'));
    });
    if (drafts.get(player.id) !== draft) return;
    if (action === 'place') finishDraft(player, draft);
    else if (action === 'cancel') cancelDraft(player.id);
  } finally {
    adjusting.delete(player.id);
  }
}

// ---- Stage 1: choosing a plan

async function chooseForm(player) {
  const placed = previews.filter((p) => !draftOf(p) && maySee(p, player) && p.dim === player.dimension.id);
  const full = previews.length >= MAX_PREVIEWS;
  const chosen = await ask(player, 'What do you want to build?', (form, choose) => {
    if (!plans.length) form.label('There are no plans yet. They are added on the web page of this server.');
    else if (full) form.label('There are too many previews in this world. Remove one first.');
    else for (const plan of plans) form.button(`${plan.name} (${plan.size.join(' x ')})`, () => choose({ plan }));
    if (placed.length) form.divider().button(`Placed plans (${placed.length})`, () => choose('placed'));
  });
  if (chosen === 'placed') return placedForm(player, placed);
  if (!chosen || previews.length >= MAX_PREVIEWS) return;
  const { id } = chosen.plan;
  const n = Math.max(0, ...previews.map((p) => p.n)) + 1;
  const preview = { n, plan: id, dim: player.dimension.id, x: 0, y: 0, z: 0, yaw: 0, mode: LAYERS.all, layer: 0, by: player.id, name: player.name, shared: false, marks: 1 };
  previews.push(preview);
  startDraft(player, preview, true);
}

/** For signs that are far away or built over. */
async function placedForm(player, placed) {
  const { x, z } = player.location;
  const near = placed
    .map((preview) => ({ preview, distance: Math.round(Math.hypot(x - (preview.sign ?? preview).x, z - (preview.sign ?? preview).z)) }))
    .sort((a, b) => a.distance - b.distance);
  const chosen = await ask(player, 'Placed plans', (form, choose) => {
    for (const { preview, distance } of near) form.button(`${planOf(preview).name}, ${distance} blocks away`, () => choose(preview));
  });
  if (previews.includes(chosen)) await previewForm(player, chosen);
}

/** Players with an open menu: using an item can arrive more than once. */
const busy = new Set();
/** Player id → the preview whose sign was tapped. With the plan in the hand, the use of the item arrives too. */
const tapped = new Map();
function use(player) {
  const { id } = player;
  if (busy.has(id)) return;
  busy.add(id);
  system.runTimeout(async () => {
    try {
      const draft = drafts.get(id);
      const sign = tapped.get(id);
      if (draft) await adjustForm(player, draft);
      else if (previews.includes(sign)) await previewForm(player, sign);
      else await chooseForm(player);
    } catch (err) {
      // For example, the player left meanwhile.
      console.warn(`Building plans: ${err}`);
    } finally {
      busy.delete(id);
      tapped.delete(id);
    }
  }, 2);
}

world.afterEvents.playerInteractWithEntity.subscribe(({ player, target }) => {
  const preview = target.isValid && target.typeId === SIGN ? previewOfSign(target) : undefined;
  if (!preview || !maySee(preview, player)) return;
  tapped.set(player.id, preview);
  use(player);
});
world.afterEvents.playerLeave.subscribe(({ playerId }) => {
  busy.delete(playerId);
  adjusting.delete(playerId);
  cancelDraft(playerId);
});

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
  system.runInterval(safely(followLook), 2);
  system.runInterval(safely(nameSigns), 10);
  system.runInterval(safely(remind), 100);
  system.runJob(checkForever());
  system.runJob(countForever());
});
