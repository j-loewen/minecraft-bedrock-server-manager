import fs from 'node:fs';
import path from 'node:path';
import { EXPERIMENTS, GAME_MODES, GAME_RULES, type GameMode, type WorldOptionsDto, type WorldOptionsInput } from '@bedrock/shared';
import { badRequest, conflict } from '../lib/errors';
import { readText, writeFileAtomic } from '../lib/files';
import { readNbt, writeNbt, type Compound } from '../lib/nbt';

/** SpawnY of a world whose spawn point Minecraft still has to find. */
const NO_HEIGHT = 32767;
/** In `experiments`, but not experiments themselves. */
const FLAGS = new Set(['experiments_ever_used', 'saved_with_toggled_experiments']);

interface Level {
  /** Version of the format, in front of the data. */
  format: number;
  name: string;
  root: Compound;
}

export const levelFile = (worldDir: string) => path.join(worldDir, 'level.dat');

/** Eight bytes (version of the format, length of the rest), then NBT. */
export function parseLevel(data: Buffer): Level {
  if (data.length < 8 || data.readInt32LE(4) !== data.length - 8) throw new Error('level.dat has a wrong length');
  return { format: data.readInt32LE(0), ...readNbt(data.subarray(8)) };
}

export function serializeLevel({ format, name, root }: Level): Buffer {
  const nbt = writeNbt(name, root);
  const head = Buffer.alloc(8);
  head.writeInt32LE(format, 0);
  head.writeInt32LE(nbt.length, 4);
  return Buffer.concat([head, nbt]);
}

export function readLevel(worldDir: string): Level {
  try {
    return parseLevel(fs.readFileSync(levelFile(worldDir)));
  } catch {
    throw conflict('level.dat is damaged or missing', 'file_damaged', { params: { file: 'level.dat' } });
  }
}

/** Gives a world its name in both places. Players see the one in level.dat, in the list of LAN games. */
export function nameWorld(worldDir: string, name: string) {
  const text = path.join(worldDir, 'levelname.txt');
  if (readText(text)?.trim() !== name) fs.writeFileSync(text, name);
  const file = levelFile(worldDir);
  let level: Level;
  try {
    level = parseLevel(fs.readFileSync(file));
  } catch {
    return; // Damaged or missing: for Minecraft to deal with.
  }
  const bytes = Buffer.from(name);
  const known = level.root.entries.get('LevelName');
  if (known?.type === 'string' && known.bytes.equals(bytes)) return;
  level.root.entries.set('LevelName', { type: 'string', bytes });
  const { atime, mtime } = fs.statSync(file);
  writeFileAtomic(file, serializeLevel(level));
  // Shown as the time the world was saved.
  fs.utimesSync(file, atime, mtime);
}

const number = (compound: Compound | undefined, key: string): number | null => {
  const tag = compound?.entries.get(key);
  return tag?.type === 'byte' || tag?.type === 'int' ? tag.value : null;
};
const experimentsOf = ({ root }: Level): Compound | undefined => {
  const tag = root.entries.get('experiments');
  return tag?.type === 'compound' ? tag : undefined;
};

export const experimentOn = (level: Level, id: string) => Boolean(number(experimentsOf(level), id));

export function describeLevel(level: Level): Omit<WorldOptionsDto, 'inUse' | 'difficulty' | 'cheats' | 'forcedGameMode'> {
  const { root } = level;
  const inFile = [...(experimentsOf(level)?.entries.keys() ?? [])].filter((id) => !FLAGS.has(id));
  const seed = root.entries.get('RandomSeed');
  const version = root.entries.get('lastOpenedWithVersion');
  const y = number(root, 'SpawnY');
  const rules = GAME_RULES.flatMap((rule): [string, boolean | number][] => {
    const tag = root.entries.get(rule);
    return tag?.type === 'byte' ? [[rule, tag.value !== 0]] : tag?.type === 'int' ? [[rule, tag.value]] : [];
  });
  return {
    experiments: [...new Set([...EXPERIMENTS, ...inFile])].map((id) => ({ id, on: experimentOn(level, id) })),
    rules: Object.fromEntries(rules),
    gameMode: gameModeOf(level),
    hardcore: Boolean(number(root, 'IsHardcore')),
    spawn: { x: number(root, 'SpawnX') ?? 0, y: y === null || y === NO_HEIGHT ? null : y, z: number(root, 'SpawnZ') ?? 0 },
    // As text: seeds are larger than JavaScript's exact numbers.
    seed: seed?.type === 'raw' && seed.id === 4 ? seed.bytes.readBigInt64LE().toString() : null,
    version: version?.type === 'list' ? version.items.slice(0, 4).map((t) => (t.type === 'int' ? t.value : '?')).join('.') : null,
  };
}

/** Game modes as GameType has them. */
const MODES: Record<GameMode, number> = { survival: 0, creative: 1, adventure: 2, spectator: 6 };
const gameModeOf = ({ root }: Level): GameMode | null => GAME_MODES.find((mode) => MODES[mode] === number(root, 'GameType')) ?? null;

/** What the list of worlds shows. */
export function summarizeLevel(level: Level): { gameMode: GameMode | null; locked: boolean; experiments: boolean } {
  const { root } = level;
  const ids = [...(experimentsOf(level)?.entries.keys() ?? [])].filter((id) => !FLAGS.has(id));
  return {
    gameMode: gameModeOf(level),
    // Minecraft sets it whenever achievements are gone for good, not only for creative.
    locked: Boolean(number(root, 'hasBeenLoadedInCreative')),
    experiments: experimentOn(level, 'experiments_ever_used') || ids.some((id) => experimentOn(level, id)),
  };
}

const DIFFICULTIES = ['peaceful', 'easy', 'normal', 'hard'];

/** Difficulty and cheats as the world was set up, for worlds from elsewhere. Empty if the file does not tell. */
export function settingsInLevel(worldDir: string): { difficulty?: string; 'allow-cheats'?: string } {
  try {
    const { root } = parseLevel(fs.readFileSync(levelFile(worldDir)));
    const difficulty = DIFFICULTIES[number(root, 'Difficulty') ?? -1];
    const cheats = number(root, 'cheatsEnabled');
    return { ...(difficulty && { difficulty }), ...(cheats !== null && { 'allow-cheats': String(cheats !== 0) }) };
  } catch {
    return {}; // Damaged or missing.
  }
}

/** Makes the changes and returns them as text; an empty list means that nothing is different. */
export function changeLevel(level: Level, { experiments = {}, rules = {}, gameMode, hardcore, spawn }: WorldOptionsInput): string[] {
  const { root } = level;
  const changes: string[] = [];
  const set = (compound: Compound, key: string, type: 'byte' | 'int', value: number) => {
    if (number(compound, key) === value) return;
    compound.entries.set(key, { type, value });
    changes.push(`${key}=${value}`);
  };

  const switched = Object.entries(experiments).filter(([id, on]) => experimentOn(level, id) !== on);
  if (switched.length) {
    const known = experimentsOf(level) ?? { type: 'compound' as const, entries: new Map() };
    for (const [id, on] of switched) {
      if (FLAGS.has(id) || (!known.entries.has(id) && !(EXPERIMENTS as readonly string[]).includes(id))) throw badRequest(`Unknown experiment ${id}`);
      set(known, id, 'byte', on ? 1 : 0);
    }
    root.entries.set('experiments', known);
    const any = [...known.entries].some(([id]) => !FLAGS.has(id) && number(known, id));
    known.entries.set('saved_with_toggled_experiments', { type: 'byte', value: any ? 1 : 0 });
    // A world remembers this for good, as in the game.
    if (any) known.entries.set('experiments_ever_used', { type: 'byte', value: 1 });
  }
  for (const [rule, value] of Object.entries(rules)) {
    const tag = root.entries.get(rule);
    const type = typeof value === 'boolean' ? 'byte' : 'int';
    if (!(GAME_RULES as readonly string[]).includes(rule) || tag?.type !== type) throw badRequest(`Unknown game rule ${rule}`);
    set(root, rule, type, Number(value));
  }
  if (gameMode) set(root, 'GameType', 'int', MODES[gameMode]);
  if (hardcore !== undefined) set(root, 'IsHardcore', 'byte', hardcore ? 1 : 0);
  if (spawn) {
    set(root, 'SpawnX', 'int', spawn.x);
    set(root, 'SpawnY', 'int', spawn.y ?? NO_HEIGHT);
    set(root, 'SpawnZ', 'int', spawn.z);
  }
  return changes;
}
