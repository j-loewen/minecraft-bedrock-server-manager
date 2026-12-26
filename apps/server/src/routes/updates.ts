import type { FastifyInstance } from 'fastify';
import { installVersionSchema, updatePolicySchema } from '@bedrock/shared';
import type { UpdateService } from '../bedrock/updates';
import { parse } from '../lib/errors';
import { requirePermission } from '../plugins/auth';
import { logActivity } from '../services/activity';

/** Versions of the Minecraft server. */
export async function updateRoutes(app: FastifyInstance, { updates }: { updates: UpdateService }) {
  app.get('/api/updates', async (req) => {
    requirePermission(req, 'updates');
    return updates.status();
  });

  app.post('/api/updates/check', async (req) => {
    requirePermission(req, 'updates');
    await updates.check();
    return updates.status();
  });

  // Goes on after the answer; the live stream tells when there is news.
  app.post('/api/updates/install', async (req, reply) => {
    const { user } = requirePermission(req, 'updates');
    updates.start(parse(installVersionSchema, req.body ?? {}).version, user.username);
    return reply.code(202).send(updates.status());
  });

  app.put('/api/updates/settings', async (req) => {
    requirePermission(req, 'updates');
    updates.saveSettings(parse(updatePolicySchema, req.body));
    logActivity(req, 'update_settings');
    return updates.status();
  });
}
