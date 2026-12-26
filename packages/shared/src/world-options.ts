import { z } from 'zod';

/** Experiments of Minecraft 1.26.71, by their names in level.dat. A world can have others too: they are kept and shown. */
export const EXPERIMENTS = [
  'gametest', 'upcoming_creator_features', 'experimental_creator_cameras', 'custom_projectiles', 'voxel_shapes',
  'offhand_parity', 'villager_trades_rebalance', 'nether_spawning_balance',
] as const;
/** The experiment "Beta APIs". */
export const BETA_APIS = 'gametest';

/** Game rules as level.dat names them. */
export const GAME_RULES = [
  'commandblockoutput', 'commandblocksenabled', 'dodaylightcycle', 'doentitydrops', 'dofiretick', 'doimmediaterespawn', 'doinsomnia',
  'dolimitedcrafting', 'domobloot', 'domobspawning', 'dotiledrops', 'doweathercycle', 'drowningdamage', 'falldamage', 'firedamage',
  'freezedamage', 'functioncommandlimit', 'keepinventory', 'maxcommandchainlength', 'mobgriefing', 'naturalregeneration',
  'playerssleepingpercentage', 'projectilescanbreakblocks', 'pvp', 'randomtickspeed', 'recipesunlock', 'respawnblocksexplode',
  'sendcommandfeedback', 'showbordereffect', 'showcoordinates', 'showdaysplayed', 'showdeathmessages', 'showrecipemessages', 'showtags',
  'spawnradius', 'tntexplodes', 'tntexplosiondropdecay',
] as const;

const coordinate = z.number().int().min(-30_000_000).max(30_000_000);
const spawnSchema = z.object({
  x: coordinate,
  /** null: Minecraft finds the ground itself. */
  y: z.number().int().min(-64).max(320).nullable(),
  z: coordinate,
});

/** Only what is to be changed. */
export const worldOptionsSchema = z.object({
  experiments: z.record(z.string().max(100), z.boolean()).optional(),
  rules: z.record(z.string().max(100), z.union([z.boolean(), z.number().int().min(0).max(2147483647)])).optional(),
  hardcore: z.boolean().optional(),
  spawn: spawnSchema.optional(),
});
export type WorldOptionsInput = z.infer<typeof worldOptionsSchema>;

export interface WorldOptionsDto {
  experiments: { id: string; on: boolean }[];
  /** null while the server uses the world: it keeps newer values than the file. */
  rules: Record<string, boolean | number> | null;
  hardcore: boolean;
  spawn: z.infer<typeof spawnSchema>;
  seed: string | null;
  /** Minecraft version it was last used with. */
  version: string | null;
  /** The server runs with it, and restarts for changes. */
  inUse: boolean;
}
