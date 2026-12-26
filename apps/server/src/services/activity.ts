import { desc, lt, lte } from 'drizzle-orm';
import type { FastifyBaseLogger, FastifyRequest } from 'fastify';
import type { ActivityAction, ActivityPage, ActivityParams } from '@bedrock/shared';
import type { Db } from '../db';
import { activity } from '../db/schema';
import type { LiveHub } from '../live/hub';

const KEEP = 10_000;
const PAGE = 50;

/** Who did what, and what the app did by itself. */
export class ActivityLog {
  constructor(
    private db: Db,
    private live: LiveHub,
    private logger: FastifyBaseLogger,
  ) {}

  /** Never throws: what is recorded has happened already. */
  record(action: ActivityAction, params: ActivityParams = {}, user: string | null = null) {
    try {
      const { id } = this.db.insert(activity).values({ action, params, user }).returning({ id: activity.id }).get();
      if (id % 100 === 0) this.db.delete(activity).where(lte(activity.id, id - KEEP)).run();
      this.live.publish({ kind: 'changed', area: 'activity' });
    } catch (err) {
      this.logger.error({ err, action }, 'could not write to the activity log');
    }
  }

  page(before?: number): ActivityPage {
    const rows = this.db
      .select()
      .from(activity)
      .where(before === undefined ? undefined : lt(activity.id, before))
      .orderBy(desc(activity.id))
      .limit(PAGE + 1)
      .all();
    return { entries: rows.slice(0, PAGE).map((r) => ({ ...r, at: r.at.toISOString() })), more: rows.length > PAGE };
  }
}

/** Records something the signed-in user did. Call it after it worked. */
export const logActivity = (req: FastifyRequest, action: ActivityAction, params?: ActivityParams) =>
  req.server.activity.record(action, params, req.auth?.user.username ?? null);
