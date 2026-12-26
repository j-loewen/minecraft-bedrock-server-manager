import type { FastifyInstance } from 'fastify';
import { can, commandSchema, restartScheduleSchema, setupSchema, type QuickActionsDto } from '@bedrock/shared';
import type { BedrockService } from '../bedrock/service';
import { forbidden, parse } from '../lib/errors';
import { requirePermission, requireUser } from '../plugins/auth';
import { logActivity } from '../services/activity';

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
    logActivity(req, 'server_installed');
    return reply.code(202).send(bedrock.status());
  });

  app.post('/api/server/start', async (req, reply) => {
    requirePermission(req, 'power');
    bedrock.start();
    logActivity(req, 'server_started');
    return reply.code(202).send(bedrock.status());
  });

  app.post('/api/server/stop', async (req, reply) => {
    requirePermission(req, 'power');
    void bedrock.stop();
    logActivity(req, 'server_stopped');
    return reply.code(202).send(bedrock.status());
  });

  app.post('/api/server/restart', async (req, reply) => {
    requirePermission(req, 'power');
    bedrock.restart();
    logActivity(req, 'server_restarted');
    return reply.code(202).send(bedrock.status());
  });

  app.get('/api/server/schedule', async (req) => {
    requirePermission(req, 'power');
    return app.schedule.status();
  });

  app.put('/api/server/schedule', async (req) => {
    requirePermission(req, 'power');
    app.schedule.save(parse(restartScheduleSchema, req.body));
    logActivity(req, 'schedule_changed');
    return app.schedule.status();
  });

  app.get('/api/console', async (req) => {
    requirePermission(req, 'console');
    return bedrock.logLines();
  });

  app.get('/api/console/quick', async (req): Promise<QuickActionsDto> => {
    requirePermission(req, 'console');
    return { rules: await bedrock.gameRules(), cheats: bedrock.properties().get('allow-cheats') === 'true' };
  });

  app.post('/api/console', async (req, reply) => {
    const { user } = requirePermission(req, 'console');
    // As in the game, a leading slash is fine; the server's console does not know it.
    const command = parse(commandSchema, req.body).command.replace(/^\/\s*/, '');
    if (/^stop\b/i.test(command)) {
      // Through the app, or the end of the server would look like a crash.
      if (!can(user, 'power')) throw forbidden('You do not have permission for this', 'permission_missing');
      void bedrock.stop();
      logActivity(req, 'server_stopped');
    } else if (command) {
      bedrock.command(command, user.username);
      logActivity(req, 'command', { command });
    }
    return reply.code(204).send();
  });
}
