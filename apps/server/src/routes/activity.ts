import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { parse } from '../lib/errors';
import { requireAdmin } from '../plugins/auth';

const querySchema = z.object({ before: z.coerce.number().int().positive().optional() });

/** The activity log: admins only, it shows what everyone did. */
export async function activityRoutes(app: FastifyInstance) {
  app.get('/api/activity', async (req) => {
    requireAdmin(req);
    return app.activity.page(parse(querySchema, req.query).before);
  });
}
