// Previews of building plans: putting them up, layers, materials, and marks on wrong blocks. Runs inside Minecraft.
// The names "bsm_plans:…" are stored in worlds: never change one.
import { BlockPermutation, EntityComponentTypes, Player, system, world } from '@minecraft/server';
import { CustomForm, ObservableBoolean, ObservableNumber, ObservableString } from '@minecraft/server-ui';
// Made by the app: [{ id, name, size, blocks, texture, palette, sections: [{ x, y, z, model, sides, data }] }]
import { plans } from './plans.js';

const SECTION = 'bsm_plans:section';
const MARK = 'bsm_plans:mark';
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

/** [{ n, plan, dim, x, y, z, yaw, mode, layer, by, name, shared, marks }] */
let previews = [];
/** n → { sections: Map(section → entity), marks: Map(position → { entity, kind }) } */
const shown = new Map();
const shownOf = (preview) => {
  if (!shown.has(preview.n)) shown.set(preview.n, { sections: new Map(), marks: new Map() });
  return shown.get(preview.n);
};

const save = () => world.setDynamicProperty(SAVED, JSON.stringify(previews));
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
    if (!viewers.length) continue;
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

/** What to mark for the preview's setting. */
const marked = (preview, verdict) => (preview.marks === 0 || (verdict === 'extra' && preview.marks < 2) ? undefined : verdict);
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
    if (preview.marks) {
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
    if (!preview.marks || preview.dim !== block.dimension.id || !maySee(preview, player)) continue;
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

function* count(preview, done) {
  const plan = planOf(preview);
  const dimension = world.getDimension(preview.dim);
  const items = plan.palette.map(itemOf);
  const materials = new Map();
  const total = { blocks: 0, ok: 0, wrong: 0, unknown: 0 };
  for (const section of plan.sections) {
    const cells = cellsOf(plan, section);
    for (let i = 0; i < cells.length; i++) {
      if (i % 32 === 0) yield;
      if (cells[i] < FIRST) continue;
      const y = section.y + Math.floor(i / 256);
      if (!layerShown(preview, y)) continue;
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
  }
  done({ total, materials });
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
  const { total, materials } = await new Promise((resolve) => system.runJob(count(preview, resolve)));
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

// ---- Menus

function changed(preview) {
  // It appears again at once, with everything new.
  hide(preview);
  save();
  update();
}

/** Which way the player looks. 0 is south, then clockwise: west, north, east. */
const AHEAD = [[0, 1], [-1, 0], [0, -1], [1, 0]];
const wayOf = (player) => ((Math.round(player.getRotation().y / 90) % 4) + 4) % 4;

/** Everything about a preview in one form. What the player changes is shown at once. */
async function previewForm(player, preview) {
  const plan = planOf(preview);
  const top = plan.size[1];
  const writable = { clientWritable: true };
  const start = () => `Starts at ${preview.x}, ${preview.y}, ${preview.z}`;
  // Others can change or remove a shared preview meanwhile.
  const ifThere = (work) => (value) => {
    if (previews.includes(preview)) work(value);
  };
  for (;;) {
    const mode = new ObservableNumber(preview.mode, writable);
    const layer = new ObservableNumber(preview.layer + 1, writable);
    const oneLayer = new ObservableBoolean(preview.mode !== LAYERS.all);
    const marks = new ObservableNumber(preview.marks, writable);
    const shared = new ObservableBoolean(preview.shared, writable);
    const steps = new ObservableNumber(1, writable);
    const place = new ObservableString(start());

    const layersChanged = () => {
      for (const [section, entity] of shownOf(preview).sections) if (entity.isValid) setLayers(preview, section, entity);
      save();
      update();
    };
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
    shared.subscribe(ifThere((value) => {
      preview.shared = value;
      changed(preview);
    }));
    const move = (work) => ifThere(() => {
      work(Math.max(1, Math.round(steps.getData())));
      place.setData(start());
      changed(preview);
    });
    /** `turns`: quarter turns clockwise from where the player looks. */
    const go = (turns) => move((blocks) => {
      const [x, z] = AHEAD[(wayOf(player) + turns) % 4];
      preview.x += x * blocks;
      preview.z += z * blocks;
    });
    const oneUp = (by) => () => layer.setData(Math.min(top, Math.max(1, Math.round(layer.getData()) + by)));

    const action = await ask(player, plan.name, (form, choose) => {
      form.label(`${plan.size.join(' x ')} blocks. ${preview.by === player.id ? 'Put up by you.' : `Put up by ${preview.name}.`}`);
      form.button('Materials and progress', () => choose('materials'));
      if (top > 1) {
        form.divider().header('Layers');
        form.dropdown('Show', mode, [
          { label: 'All layers', value: LAYERS.all },
          { label: 'Only one layer', value: LAYERS.one },
          { label: 'Everything up to a layer', value: LAYERS.upTo },
        ]);
        form.slider('Layer', layer, 1, top, { step: 1, visible: oneLayer });
        form.multiButtonRow([{ label: 'Down', onClick: oneUp(-1) }, { label: 'Up', onClick: oneUp(1) }], { visible: oneLayer });
      }
      form.divider().header('Place').label(place);
      form.slider('Blocks per step', steps, 1, 16, { step: 1 });
      form.multiButtonRow([{ label: 'Left', onClick: go(3) }, { label: 'Forward', onClick: go(0) }, { label: 'Right', onClick: go(1) }]);
      form.multiButtonRow([
        { label: 'Down', onClick: move((blocks) => (preview.y -= blocks)) },
        { label: 'Back', onClick: go(2) },
        { label: 'Up', onClick: move((blocks) => (preview.y += blocks)) },
      ]);
      form.button('Turn by 90 degrees', move(() => (preview.yaw = (preview.yaw + 90) % 360)));
      form.button('To where I stand', move(() => {
        const { x, y, z } = player.location;
        Object.assign(preview, { x: Math.floor(x), y: Math.floor(y), z: Math.floor(z), dim: player.dimension.id });
      }));
      form.divider().header('Options');
      form.dropdown('Mark near me', marks, MARKS.map((label, value) => ({ label, value })));
      if (preview.by === player.id) form.toggle('Everyone sees it', shared);
      form.button('Remove the preview', () => choose('remove'));
    });
    if (!previews.includes(preview)) return;
    if (action === 'remove') {
      hide(preview);
      previews = previews.filter((p) => p !== preview);
      save();
      return;
    }
    if (action !== 'materials' || (await materialsForm(player, preview)) !== 'back' || !previews.includes(preview)) return;
  }
}

async function newForm(player, at) {
  const shared = new ObservableBoolean(true, { clientWritable: true });
  const full = previews.length >= MAX_PREVIEWS;
  const plan = await ask(player, 'Building plans', (form, choose) => {
    if (!plans.length) form.label('There are no plans yet. They are added on the web page of this server.');
    else if (full) form.label('There are too many previews in this world. Remove one first.');
    else {
      form.toggle('Everyone sees it', shared).divider().label('Which plan do you want to put up here?');
      for (const one of plans) form.button(`${one.name} (${one.size.join(' x ')})`, () => choose(one));
    }
  });
  if (!plan || previews.length >= MAX_PREVIEWS) return;
  const n = Math.max(0, ...previews.map((p) => p.n)) + 1;
  previews.push({ n, plan: plan.id, dim: player.dimension.id, ...at, yaw: 0, mode: LAYERS.all, layer: 0, by: player.id, name: player.name, shared: shared.getData(), marks: 1 });
  save();
  update();
  player.sendMessage('Use the building plan again to move the preview, show single layers, or see the materials.');
}

/** `at`: where a new preview would start. */
async function open(player, at) {
  const near = previews
    .filter((p) => maySee(p, player) && p.dim === player.dimension.id)
    .map((preview) => {
      const [w, h, d] = planOf(preview).size;
      const middle = inWorld(preview, w / 2, h / 2, d / 2);
      const p = player.location;
      return { preview, distance: Math.hypot(p.x - middle.x, p.y - middle.y, p.z - middle.z) };
    })
    .sort((a, b) => a.distance - b.distance)
    .slice(0, 12);
  if (!near.length) return newForm(player, at);
  const chosen = await ask(player, 'Building plans', (form, choose) => {
    for (const { preview, distance } of near) {
      form.button(`${planOf(preview).name}, ${Math.round(distance)} blocks away${preview.shared ? '' : ' (only you see it)'}`, () => choose(preview));
    }
    form.divider().button('Put up another plan here', () => choose('new'));
  });
  if (chosen === 'new') await newForm(player, at);
  else if (previews.includes(chosen)) await previewForm(player, chosen);
}

/** Players with an open menu: using an item can arrive more than once. */
const busy = new Set();
function use(player, at) {
  const { id } = player;
  if (busy.has(id)) return;
  busy.add(id);
  // Using it on a block arrives a second time without the block.
  system.runTimeout(async () => {
    try {
      const { x, y, z } = player.location;
      await open(player, at ?? { x: Math.floor(x), y: Math.floor(y), z: Math.floor(z) });
    } catch (err) {
      // For example, the player left meanwhile.
      console.warn(`Building plans: ${err}`);
    } finally {
      busy.delete(id);
    }
  }, 2);
}

const FACES = { Up: [0, 1, 0], Down: [0, -1, 0], North: [0, 0, -1], South: [0, 0, 1], West: [-1, 0, 0], East: [1, 0, 0] };
system.beforeEvents.startup.subscribe(({ itemComponentRegistry }) => {
  itemComponentRegistry.registerCustomComponent('bsm_plans:open', {
    onUseOn({ source, block, blockFace }) {
      const [x, y, z] = FACES[blockFace];
      if (source instanceof Player) use(source, { x: block.x + x, y: block.y + y, z: block.z + z });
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
  system.runInterval(safely(remind), 100);
  system.runJob(checkForever());
});
