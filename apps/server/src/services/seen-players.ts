import { eq, sql } from 'drizzle-orm';
import type { OnlinePlayer } from '@bedrock/shared';
import type { Db } from '../db';
import { players } from '../db/schema';

/** Remembers who joined. Players without an XUID (online-mode off) cannot be told apart, so they are not. */
export function recordJoin(db: Db, { xuid, name }: { xuid: string; name: string }) {
  if (!xuid) return;
  const now = new Date();
  db.insert(players)
    .values({ xuid, name, firstSeen: now, lastSeen: now })
    // Gamertags can change.
    .onConflictDoUpdate({ target: players.xuid, set: { name, lastSeen: now } })
    .run();
}

export function recordLeave(db: Db, player: OnlinePlayer) {
  if (!player.xuid) return;
  const now = new Date();
  const seconds = Math.max(0, Math.round((now.getTime() - new Date(player.since).getTime()) / 1000));
  db.update(players)
    .set({ lastSeen: now, playSeconds: sql`${players.playSeconds} + ${seconds}` })
    .where(eq(players.xuid, player.xuid))
    .run();
}

export const seenPlayers = (db: Db) => db.select().from(players).all();
