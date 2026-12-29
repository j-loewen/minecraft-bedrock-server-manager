// Picture frames: hanging them on walls, the menu, and taking them down. Runs inside Minecraft.
// The names "bsm_pictures:…" are stored in worlds: never change one.
import { EntityComponentTypes, EquipmentSlot, GameMode, ItemStack, Player, system, world } from '@minecraft/server';
import { CustomForm, ObservableNumber } from '@minecraft/server-ui';
// Made by the app: [{ id, name, width, height, icon }], and the id of the resource pack with the icons
import { pack, pictures } from './pictures.js';

const FRAME = 'bsm_pictures:frame';
const PICTURE = 'bsm_pictures:picture';
const PER_PAGE = 24;
const MAX_SIZE = 16;
/** Half the height of the box that can be tapped (entities/picture.json): a picture's middle is that much above its position. */
const HALF_BOX = 0.4;
/** Distance from the wall, so that the two don't flicker. */
const GAP = 1 / 32;

/** Walls by the side that is used: the way out of the wall, and the rotation that looks that way. */
const WALLS = {
  South: { x: 0, z: 1, yaw: 0 },
  West: { x: -1, z: 0, yaw: 90 },
  North: { x: 0, z: -1, yaw: 180 },
  East: { x: 1, z: 0, yaw: 270 },
};
const wallOf = (yaw) => Object.values(WALLS).find((w) => w.yaw === yaw) ?? WALLS.South;

/** Players with an open menu: a tap can arrive more than once. */
const busy = new Set();

const mayBuild = (player) => ![GameMode.Adventure, GameMode.Spectator].includes(player.getGameMode());
const get = (entity, key) => Number(entity.getProperty(`bsm_pictures:${key}`));
const set = (entity, key, value) => entity.setProperty(`bsm_pictures:${key}`, value);
/** With an even number of blocks, the middle is between two of them. */
const shift = (length) => (Math.ceil(length - 0.001) % 2 === 0 ? 0.5 : 0);

/** Where a picture goes whose middle is in this block in front of the wall. */
function place({ x, y, z }, wall, width, height) {
  const along = 0.5 + shift(width);
  return {
    x: wall.x ? x + (wall.x > 0 ? GAP : 1 - GAP) : x + along,
    y: y + 0.5 + shift(height) - HALF_BOX,
    z: wall.z ? z + (wall.z > 0 ? GAP : 1 - GAP) : z + along,
  };
}

/** The block a picture was hung at. */
function blockOf(entity) {
  const { x, y, z } = entity.location;
  const wall = wallOf(get(entity, 'yaw'));
  const along = shift(get(entity, 'width'));
  return {
    x: Math.floor(wall.x ? x : x - along),
    y: Math.floor(y + HALF_BOX - shift(get(entity, 'height'))),
    z: Math.floor(wall.z ? z : z - along),
  };
}

/** Shows a picture at a block, with its longer side `size` blocks long. */
function show(entity, block, picture, size) {
  const wall = wallOf(get(entity, 'yaw'));
  const longer = Math.max(picture.width, picture.height);
  const width = Math.max(0.01, (size * picture.width) / longer);
  const height = Math.max(0.01, (size * picture.height) / longer);
  set(entity, 'picture', picture.id);
  set(entity, 'width', width);
  set(entity, 'height', height);
  entity.teleport(place(block, wall, width, height), { rotation: { x: 0, y: wall.yaw } });
}

const sizeOf = (entity) => Math.min(MAX_SIZE, Math.max(1, Math.round(Math.max(get(entity, 'width'), get(entity, 'height')))));
const pictureOf = (entity) => pictures.find((p) => p.id === get(entity, 'picture'));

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

/** Returns the picture a player picks, or undefined. */
async function pick(player) {
  for (let page = 0; ; ) {
    const chosen = await ask(player, 'Choose a picture', (form, choose) => {
      if (!pictures.length) form.label('There are no pictures yet. They are added on the web page of this server.');
      for (const picture of pictures.slice(page * PER_PAGE, (page + 1) * PER_PAGE)) {
        form.button(picture.name, () => choose(picture), { imageDetails: { imagePackId: pack, imageSrc: picture.icon } });
      }
      const pages = Math.ceil(pictures.length / PER_PAGE);
      if (pages < 2) return;
      form.divider().label(`Page ${page + 1} of ${pages}`);
      form.multiButtonRow([
        { label: 'Back', onClick: () => choose(page - 1), options: { disabled: page === 0 } },
        { label: 'Next', onClick: () => choose(page + 1), options: { disabled: page === pages - 1 } },
      ]);
    });
    if (typeof chosen !== 'number') return chosen;
    page = chosen;
  }
}

function takeDown(player, entity) {
  if (!entity.isValid) return;
  const { dimension, location } = entity;
  const wall = wallOf(get(entity, 'yaw'));
  entity.remove();
  if (player.getGameMode() !== GameMode.Creative) dimension.spawnItem(new ItemStack(FRAME, 1), { x: location.x + wall.x * 0.3, y: location.y + HALF_BOX, z: location.z + wall.z * 0.3 });
}

async function menu(player, entity) {
  for (;;) {
    // What was set can only be read in the next tick.
    await system.waitTicks(1);
    if (!entity.isValid) return;
    const block = blockOf(entity);
    if (pictureOf(entity)) {
      const size = new ObservableNumber(sizeOf(entity), { clientWritable: true });
      // The picture on the wall changes while the slider moves.
      size.subscribe((value) => {
        const picture = entity.isValid ? pictureOf(entity) : undefined;
        if (picture) show(entity, block, picture, Math.min(MAX_SIZE, Math.max(1, Math.round(value))));
      });
      const action = await ask(player, pictureOf(entity).name, (form, choose) => {
        form.slider('Longer side, in blocks', size, 1, MAX_SIZE, { step: 1 });
        form.divider().button('Change the picture', () => choose('change')).button('Take it down', () => choose('remove'));
      });
      if (action === 'remove') takeDown(player, entity);
      if (action !== 'change') return;
    }
    const picture = await pick(player);
    if (!picture || !entity.isValid) return;
    show(entity, block, picture, sizeOf(entity));
  }
}

/** One menu per player at a time. */
async function withMenu(player, work) {
  const { id } = player;
  if (busy.has(id)) return;
  busy.add(id);
  try {
    await work();
  } catch (err) {
    // For example, the player left meanwhile.
    console.warn(`Picture frames: ${err}`);
  } finally {
    busy.delete(id);
  }
}

function hang(player, block, face) {
  const wall = WALLS[face];
  if (!wall || !mayBuild(player)) return;
  const front = { x: block.x + wall.x, y: block.y, z: block.z + wall.z };
  const entity = block.dimension.spawnEntity(PICTURE, place(front, wall, 1, 1));
  entity.setRotation({ x: 0, y: wall.yaw });
  set(entity, 'yaw', wall.yaw);
  if (player.getGameMode() !== GameMode.Creative) {
    const hands = player.getComponent(EntityComponentTypes.Equippable);
    const item = hands?.getEquipment(EquipmentSlot.Mainhand);
    if (item?.typeId === FRAME) {
      const last = item.amount === 1;
      if (!last) item.amount--;
      hands.setEquipment(EquipmentSlot.Mainhand, last ? undefined : item);
    }
  }
  void withMenu(player, () => menu(player, entity));
}

system.beforeEvents.startup.subscribe(({ itemComponentRegistry }) => {
  itemComponentRegistry.registerCustomComponent('bsm_pictures:hang', {
    onUseOn({ source, block, blockFace }) {
      if (source instanceof Player) system.run(() => hang(source, block, blockFace));
    },
  });
});

world.afterEvents.playerInteractWithEntity.subscribe(({ player, target }) => {
  if (target.isValid && target.typeId === PICTURE && mayBuild(player)) void withMenu(player, () => menu(player, target));
});

world.afterEvents.entityHitEntity.subscribe(({ damagingEntity, hitEntity }) => {
  if (hitEntity.isValid && hitEntity.typeId === PICTURE && damagingEntity instanceof Player && mayBuild(damagingEntity)) takeDown(damagingEntity, hitEntity);
});
