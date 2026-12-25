import type { FastifyInstance } from 'fastify';
import { can, commandSchema, setupSchema } from '@bedrock/shared';
import type { BedrockService } from '../bedrock/service';
import { forbidden, parse } from '../lib/errors';
import { requirePermission, requireUser } from '../plugins/auth';

/** The Minecraft server: status for everyone, actions by permission. */
export async function serverRoutes(app: FastifyInstance, { bedrock }: { bedrock: BedrockService }) {
  app.get('/api/server', async (req) => {
    requireUser(req);
    return bedrock.status();
  });

  app.get('/api/server/connection', async (req) => {
    requireUser(req);
    return bedrock.connection();
  });

  // The set-up installs a program and changes settings.
  app.post('/api/server/setup', async (req, reply) => {
    requirePermission(req, 'settings');
    requirePermission(req, 'updates');
    bedrock.setup(parse(setupSchema, req.body));
    return reply.code(202).send(bedrock.status());
  });

  app.post('/api/server/start', async (req, reply) => {
    requirePermission(req, 'power');
    bedrock.start();
    return reply.code(202).send(bedrock.status());
  });

  app.post('/api/server/stop', async (req, reply) => {
    requirePermission(req, 'power');
    void bedrock.stop();
    return reply.code(202).send(bedrock.status());
  });

  app.post('/api/server/restart', async (req, reply) => {
    requirePermission(req, 'power');
    bedrock.restart();
    return reply.code(202).send(bedrock.status());
  });

  app.get('/api/console', async (req) => {
    requirePermission(req, 'console');
    return bedrock.logLines();
  });

  app.post('/api/console', async (req, reply) => {
    const { user } = requirePermission(req, 'console');
    // As in the game, a leading slash is fine; the server's console does not know it.
    const command = parse(commandSchema, req.body).command.replace(/^\/\s*/, '');
    if (/^stop\b/i.test(command)) {
      // Through the app, or the end of the server would look like a crash.
      if (!can(user, 'power')) throw forbidden('You do not have permission for this', 'permission_missing');
      void bedrock.stop();
    } else if (command) bedrock.command(command, user.username);
    return reply.code(204).send();
  });
}
