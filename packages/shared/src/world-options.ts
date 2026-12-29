import { z } from 'zod';
import { GAME_MODES, type GameMode } from './worlds';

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

/** How game rules are grouped and sorted in the UI. Also has rules only a running server tells; rules missing here are shown last. */
export const RULE_GROUPS = {
  world: ['dodaylightcycle', 'doweathercycle', 'playerssleepingpercentage', 'dofiretick', 'randomtickspeed'],
  players: ['pvp', 'keepinventory', 'naturalregeneration', 'doimmediaterespawn', 'spawnradius'],
  damage: ['falldamage', 'firedamage', 'drowningdamage', 'freezedamage'],
  mobs: ['domobspawning', 'doinsomnia', 'mobgriefing'],
  drops: ['domobloot', 'doentitydrops', 'dotiledrops'],
  explosions: ['tntexplodes', 'tntexplosiondropdecay', 'respawnblocksexplode', 'projectilescanbreakblocks'],
  recipes: ['recipesunlock', 'dolimitedcrafting', 'showrecipemessages'],
  display: ['showcoordinates', 'showdaysplayed', 'locatorbar', 'playerwaypoints', 'showdeathmessages', 'showtags', 'showbordereffect'],
  commands: ['commandblocksenabled', 'commandblockoutput', 'sendcommandfeedback', 'functioncommandlimit', 'maxcommandchainlength'],
} as const;

/** Rules Minecraft only lets change with cheats on ("Cheats only" in https://minecraft.wiki/w/Game_rule, Bedrock Edition). */
export const CHEAT_RULES: ReadonlySet<string> = new Set([
  'dodaylightcycle', 'doweathercycle', 'randomtickspeed', 'keepinventory', 'falldamage', 'firedamage', 'drowningdamage', 'freezedamage',
  'domobspawning', 'doinsomnia', 'mobgriefing', 'doentitydrops', 'dolimitedcrafting', 'showbordereffect',
  'commandblocksenabled', 'commandblockoutput', 'sendcommandfeedback', 'functioncommandlimit', 'maxcommandchainlength',
]);

const coordinate = z.number().int().min(-30_000_000).max(30_000_000);
const spawnSchema = z.object({
  x: coordinate,
  /** null: Minecraft finds the ground itself. */
  y: z.number().int().min(-64).max(320).nullable(),
  z: coordinate,
});

export const DIFFICULTIES = ['peaceful', 'easy', 'normal', 'hard'] as const;

/** Only what is to be changed. */
export const worldOptionsSchema = z.object({
  experiments: z.record(z.string().max(100), z.boolean()).optional(),
  rules: z.record(z.string().max(100), z.union([z.boolean(), z.number().int().min(0).max(2147483647)])).optional(),
  gameMode: z.enum(GAME_MODES).optional(),
  hardcore: z.boolean().optional(),
  spawn: spawnSchema.optional(),
  difficulty: z.enum(DIFFICULTIES).optional(),
  cheats: z.boolean().optional(),
});
export type WorldOptionsInput = z.infer<typeof worldOptionsSchema>;

export interface WorldOptionsDto {
  experiments: { id: string; on: boolean }[];
  /** From the server while it uses the world, which can have rules with texts too; null: it can't tell now. */
  rules: Record<string, boolean | number | string> | null;
  /** null: never set for this world. It then keeps what server.properties has when the server switches to it. */
  difficulty: string | null;
  cheats: boolean | null;
  /** The world's own; null: one this app does not know. */
  gameMode: GameMode | null;
  /** The settings force this one for whatever world the server uses; null: they don't. */
  forcedGameMode: GameMode | null;
  hardcore: boolean;
  spawn: z.infer<typeof spawnSchema>;
  seed: string | null;
  /** Minecraft version it was last used with. */
  version: string | null;
  /** The server runs with it, and restarts for changes in level.dat. */
  inUse: boolean;
}
