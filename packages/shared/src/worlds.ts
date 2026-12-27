import { z } from 'zod';
import { rule } from './errors';
import { settingValueOk } from './settings';

/** Name of a world, which is also its folder's name. */
export const worldNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine((v) => settingValueOk('level-name', v) && !v.startsWith('.') && !v.endsWith('.'), rule('This is not possible as the name of a world', 'world_name_format'));

export const createWorldSchema = z.object({
  name: worldNameSchema,
  /** Empty: a random one. */
  seed: z.string().trim().max(100).refine((v) => settingValueOk('level-seed', v), rule('A seed is a single line', 'single_line')).default(''),
});
export type CreateWorldInput = z.input<typeof createWorldSchema>;

export const nameWorldSchema = z.object({ name: worldNameSchema });

/** Upload: into an existing world (`replace`), or as a new one. Without a name, the file tells it. */
export const uploadWorldSchema = z.object({
  replace: z.string().min(1).optional(),
  name: worldNameSchema.optional(),
  /** Name of the uploaded file. */
  file: z.string().max(300).optional(),
});

/**
 * Why a backup was made: by a user, by the clock, or by the app before it changed the world.
 * These are part of the files' names: never rename one.
 */
export const BACKUP_KINDS = ['manual', 'automatic', 'before-replace', 'before-restore', 'before-delete', 'before-update', 'before-change'] as const;
export type BackupKind = (typeof BACKUP_KINDS)[number];

export const backupSettingsSchema = z.object({
  /** Hours between automatic backups; 0: none. */
  everyHours: z.number().int().min(0).max(24 * 30),
  /** How many automatic backups of each world stay; as many of those made before changes. */
  keep: z.number().int().min(1).max(1000),
});
export type BackupSettings = z.infer<typeof backupSettingsSchema>;
export const DEFAULT_BACKUP_SETTINGS: BackupSettings = { everyHours: 24, keep: 7 };

export const GAME_MODES = ['survival', 'creative', 'adventure', 'spectator'] as const;
export type GameMode = (typeof GAME_MODES)[number];

/**
 * Why a world gives no achievements. locked: Minecraft says so in level.dat, for good. The others
 * lead to that, but Minecraft only notes it when it loads or saves the world.
 */
export const NO_ACHIEVEMENTS = ['locked', 'creative', 'cheats', 'experiments'] as const;
export type NoAchievements = (typeof NO_ACHIEVEMENTS)[number];

export interface WorldDto {
  name: string;
  /** The world the server uses. */
  active: boolean;
  /** null: it is created when the server starts. */
  size: number | null;
  /** When it was last saved. */
  modified: string | null;
  /** null: not known. */
  gameMode: GameMode | null;
  /** null: never set for this world. */
  difficulty: string | null;
  /** Empty: it gives achievements; null: not known. */
  noAchievements: NoAchievements[] | null;
}

export interface BackupDto {
  /** Name of its file. */
  id: string;
  world: string;
  kind: BackupKind;
  createdAt: string;
  size: number;
}

export interface WorldsDto {
  worlds: WorldDto[];
  /** Newest first. */
  backups: BackupDto[];
  settings: BackupSettings;
  /** A world is being changed or backed up right now. */
  busy: boolean;
  /** Free space where the worlds are, in bytes. */
  free: number;
}
