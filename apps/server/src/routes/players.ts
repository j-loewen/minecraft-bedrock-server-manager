import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  allowlistAddSchema,
  allowlistRemoveSchema,
  kickSchema,
  PLAYER_LEVELS,
  playerLevelSchema,
  xuidSchema,
  type PlayerDto,
  type PlayerLevel,
  type PlayersDto,
} from '@bedrock/shared';
import { isEntryOf, readAllowlist, readPermissions, writeAllowlist, writePermissions } from '../bedrock/access-files';
import type { BedrockService } from '../bedrock/service';
import type { AppConfig } from '../config';
import type { Db } from '../db';
import { conflict, parse } from '../lib/errors';
import { publishChange } from '../live/hub';
import { requirePermission } from '../plugins/auth';
import { logActivity } from '../services/activity';
import { seenPlayers } from '../services/seen-players';

type Params = { Params: { xuid: string } };

/** Everyone who joined, is on the allowlist or has a permission level of their own. */
export async function playerRoutes(app: FastifyInstance, { db, config, bedrock }: { db: Db; config: AppConfig; bedrock: BedrockService }) {
  const dir = config.serverDir;

  const list = (): PlayersDto => {
    bedrock.assertInstalled();
    const status = bedrock.status();
    const players: PlayerDto[] = seenPlayers(db).map((p) => ({
      name: p.name,
      xuid: p.xuid,
      online: false,
      firstSeen: p.firstSeen.toISOString(),
      lastSeen: p.lastSeen.toISOString(),
      playSeconds: p.playSeconds,
      allowlisted: false,
      ignoresPlayerLimit: false,
      level: null,
    }));
    const add = (name: string | null, xuid: string | null) => {
      const player: PlayerDto = { name, xuid, online: false, firstSeen: null, lastSeen: null, playSeconds: 0, allowlisted: false, ignoresPlayerLimit: false, level: null };
      players.push(player);
      return player;
    };
    for (const entry of readAllowlist(dir)) {
      const player = players.find((p) => isEntryOf(entry, p)) ?? add(entry.name, entry.xuid ?? null);
      player.allowlisted = true;
      player.ignoresPlayerLimit = entry.ignoresPlayerLimit === true;
    }
    for (const entry of readPermissions(dir)) {
      (players.find((p) => p.xuid === entry.xuid) ?? add(null, entry.xuid)).level = entry.permission;
    }
    for (const { xuid, name, since } of status.players) {
      const player = players.find((p) => (xuid ? p.xuid === xuid : p.name === name)) ?? add(name, xuid || null);
      player.online = true;
      player.playSeconds += Math.max(0, Math.round((Date.now() - new Date(since).getTime()) / 1000));
    }
    const level = bedrock.properties().get('default-player-permission-level') as PlayerLevel;
    return { players, allowListOn: status.allowList, defaultLevel: PLAYER_LEVELS.includes(level) ? level : 'member' };
  };

  const changed = (req: FastifyRequest, file: 'allowlist' | 'permission') => {
    bedrock.reload(file);
    publishChange(req, 'players');
    return list();
  };

  app.get('/api/players', async (req) => {
    requirePermission(req, 'players');
    return list();
  });

  app.post('/api/players/allowlist', async (req) => {
    requirePermission(req, 'players');
    bedrock.assertInstalled();
    const { name, ignoresPlayerLimit } = parse(allowlistAddSchema, req.body);
    // Someone who has been here is added with the account id, which survives a change of name.
    const xuid = seenPlayers(db).find((p) => p.name.toLowerCase() === name.toLowerCase())?.xuid;
    const entries = readAllowlist(dir);
    if (entries.some((e) => isEntryOf(e, { name, xuid }))) throw conflict('This player is already on the allowlist', 'already_allowlisted');
    writeAllowlist(dir, [...entries, { ignoresPlayerLimit, name, ...(xuid && { xuid }) }]);
    logActivity(req, 'player_allowed', { name });
    return changed(req, 'allowlist');
  });

  app.post('/api/players/allowlist/remove', async (req) => {
    requirePermission(req, 'players');
    bedrock.assertInstalled();
    const player = parse(allowlistRemoveSchema, req.body);
    writeAllowlist(dir, readAllowlist(dir).filter((e) => !isEntryOf(e, player)));
    logActivity(req, 'player_disallowed', { name: player.name ?? player.xuid ?? '' });
    return changed(req, 'allowlist');
  });

  app.put<Params>('/api/players/:xuid/level', async (req) => {
    requirePermission(req, 'players');
    bedrock.assertInstalled();
    const xuid = parse(xuidSchema, req.params.xuid);
    const { level } = parse(playerLevelSchema, req.body);
    const others = readPermissions(dir).filter((e) => e.xuid !== xuid);
    writePermissions(dir, level ? [...others, { permission: level, xuid }] : others);
    logActivity(req, 'player_level', { name: seenPlayers(db).find((p) => p.xuid === xuid)?.name ?? xuid, level: level ?? 'default' });
    return changed(req, 'permission');
  });

  app.post<Params>('/api/players/:xuid/kick', async (req, reply) => {
    const { user } = requirePermission(req, 'players');
    const xuid = parse(xuidSchema, req.params.xuid);
    const { reason } = parse(kickSchema, req.body ?? {});
    const player = bedrock.onlinePlayer(xuid);
    if (!player) throw conflict('This player is not online', 'player_offline');
    bedrock.command(`kick ${xuid}${reason && ` "${reason}"`}`, user.username);
    logActivity(req, 'player_kicked', { name: player.name });
    return reply.code(204).send();
  });
}
