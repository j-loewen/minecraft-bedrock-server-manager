import { z } from 'zod';
import { rule } from './errors';

export const PLAYER_LEVELS = ['visitor', 'member', 'operator'] as const;
export type PlayerLevel = (typeof PLAYER_LEVELS)[number];

export interface PlayerDto {
  /** Gamertag; null for someone only known from permissions.json. */
  name: string | null;
  /** Xbox account id; null until someone on the allowlist has joined. */
  xuid: string | null;
  online: boolean;
  firstSeen: string | null;
  lastSeen: string | null;
  playSeconds: number;
  allowlisted: boolean;
  /** Can join even when the server is full (allowlist). */
  ignoresPlayerLimit: boolean;
  /** Own permission level; null: the server's default. */
  level: PlayerLevel | null;
}

export interface PlayersDto {
  players: PlayerDto[];
  /** Only players on the allowlist may join. */
  allowListOn: boolean;
  defaultLevel: PlayerLevel;
}

/** Goes into files and, in quotes, into console commands. */
// eslint-disable-next-line no-control-regex
const quotable = (v: string) => !/["\\\u0000-\u001f\u007f\u2028\u2029]/.test(v);

export const gamertagSchema = z.string().trim().min(1).max(32).refine(quotable, rule('This is not a gamertag', 'gamertag_format'));
export const xuidSchema = z.string().regex(/^\d{1,20}$/);

export const allowlistAddSchema = z.object({ name: gamertagSchema, ignoresPlayerLimit: z.boolean().default(false) });
export type AllowlistAddInput = z.input<typeof allowlistAddSchema>;

/** Entries without an XUID are known by name only. */
export const allowlistRemoveSchema = z.object({ name: gamertagSchema.nullish(), xuid: xuidSchema.nullish() }).refine((v) => v.name || v.xuid);
export type AllowlistRemoveInput = z.infer<typeof allowlistRemoveSchema>;

export const playerLevelSchema = z.object({ level: z.enum(PLAYER_LEVELS).nullable() });

export const kickSchema = z.object({
  reason: z.string().trim().max(200).refine(quotable, rule('No quotes, backslashes or line breaks', 'kick_reason_format')).default(''),
});
