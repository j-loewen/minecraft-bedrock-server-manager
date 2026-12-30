import fs from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyError } from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { sql } from 'drizzle-orm';
import { APP_ID } from '@bedrock/shared';
import { purgeExpiredSessions } from './auth/sessions';
import { AddonService } from './bedrock/addons';
import { PictureService } from './bedrock/pictures';
import { PlanService } from './bedrock/plans';
import { BedrockService } from './bedrock/service';
import { UpdateService } from './bedrock/updates';
import { WorldService } from './bedrock/worlds';
import type { AppConfig } from './config';
import type { Db } from './db';
import { HttpError } from './lib/errors';
import { acceptUploads } from './lib/upload';
import { LiveHub } from './live/hub';
import authPlugin from './plugins/auth';
import { activityRoutes } from './routes/activity';
import { addonRoutes } from './routes/addons';
import { adminRoutes } from './routes/admin';
import { authRoutes } from './routes/auth';
import { liveRoutes } from './routes/live';
import { meRoutes } from './routes/me';
import { pictureRoutes } from './routes/pictures';
import { planRoutes } from './routes/plans';
import { playerRoutes } from './routes/players';
import { serverRoutes } from './routes/server';
import { settingsRoutes } from './routes/settings';
import { updateRoutes } from './routes/updates';
import { worldRoutes } from './routes/worlds';
import { ActivityLog } from './services/activity';
import { RestartScheduler } from './services/restart-schedule';

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'", // Mantine injects style tags
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
  "form-action 'self'",
].join('; ');

declare module 'fastify' {
  interface FastifyInstance {
    live: LiveHub;
    bedrock: BedrockService;
    worlds: WorldService;
    plans: PlanService;
    updates: UpdateService;
    schedule: RestartScheduler;
    activity: ActivityLog;
  }
}

export async function buildApp(config: AppConfig, db: Db) {
  const app = Fastify({
    logger: config.logLevel === 'silent' ? false : { level: config.logLevel },
    trustProxy: config.trustProxy,
    bodyLimit: 1024 * 1024,
    // Names of worlds and backups, percent-encoded.
    routerOptions: { maxParamLength: 2000 },
  });

  app.setErrorHandler((err: FastifyError | HttpError, req, reply) => {
    if (err instanceof HttpError) {
      return reply.code(err.statusCode).send({ error: err.code, message: err.message, params: err.params, details: err.details });
    }
    const status = err.statusCode ?? 500;
    if (status >= 500) {
      req.log.error(err);
      return reply.code(500).send({ error: 'internal', message: 'Internal server error' });
    }
    const code = status === 429 ? 'rate_limited' : status === 413 ? 'too_large' : (err.code ?? 'error');
    return reply.code(status).send({ error: code, message: err.message });
  });

  app.addHook('onSend', async (_req, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'same-origin');
    reply.header('X-Frame-Options', 'DENY');
    if (String(reply.getHeader('content-type') ?? '').startsWith('text/html')) reply.header('Content-Security-Policy', CSP);
    return payload;
  });

  // Open event streams are ended before the server closes, or shutdown would wait for them.
  const live = new LiveHub();
  app.decorate('live', live);
  const activity = new ActivityLog(db, live, app.log);
  app.decorate('activity', activity);
  const bedrock = new BedrockService(config, db, live, app.log, activity);
  app.decorate('bedrock', bedrock);
  const worlds = new WorldService(config, db, live, bedrock, app.log, activity);
  app.decorate('worlds', worlds);
  const pictures = new PictureService(config, bedrock, worlds);
  const plans = new PlanService(config, bedrock, worlds);
  app.decorate('plans', plans);
  const updates = new UpdateService(config, db, live, bedrock, worlds, app.log, activity);
  app.decorate('updates', updates);
  const schedule = new RestartScheduler(db, live, bedrock, activity, app.log);
  app.decorate('schedule', schedule);
  app.addHook('preClose', async () => live.closeAll());
  app.addHook('onClose', async () => {
    worlds.close();
    updates.close();
    schedule.close();
    await bedrock.close();
  });

  await app.register(cookie);
  await app.register(rateLimit, { global: false });
  await app.register(authPlugin, { db, config });

  acceptUploads(app);

  app.get('/api/health', async () => {
    db.run(sql`select 1`);
    return { ok: true, app: APP_ID };
  });
  await app.register(authRoutes, { db, config });
  await app.register(meRoutes, { db });
  await app.register(adminRoutes, { db, config });
  await app.register(activityRoutes);
  await app.register(serverRoutes, { bedrock });
  await app.register(settingsRoutes, { bedrock });
  await app.register(playerRoutes, { db, config, bedrock });
  await app.register(addonRoutes, { config, addons: new AddonService(config, db, live, bedrock, worlds) });
  await app.register(updateRoutes, { updates });
  await app.register(worldRoutes, { config, worlds });
  await app.register(pictureRoutes, { pictures });
  await app.register(planRoutes, { plans });
  await app.register(liveRoutes, { db, config });

  const webDist = config.webDist;
  if (webDist && fs.existsSync(path.join(webDist, 'index.html'))) {
    await app.register(fastifyStatic, {
      root: webDist,
      setHeaders: (res, filePath) => {
        // Vite emits content-hashed file names under /assets, so they can be cached forever.
        const hashed = filePath.includes(`${path.sep}assets${path.sep}`);
        res.header('Cache-Control', hashed ? 'public, max-age=31536000, immutable' : 'no-cache');
      },
    });
  }

  app.setNotFoundHandler((req, reply) => {
    // SPA fallback: unknown non-API GETs get index.html so client-side routes work on reload.
    if (webDist && req.method === 'GET' && !req.url.startsWith('/api/')) {
      return reply.header('Cache-Control', 'no-cache').sendFile('index.html');
    }
    return reply.code(404).send({ error: 'not_found', message: 'Not found' });
  });

  purgeExpiredSessions(db);
  const cleanup = setInterval(() => purgeExpiredSessions(db), 60 * 60 * 1000);
  cleanup.unref();
  app.addHook('onClose', async () => clearInterval(cleanup));

  return app;
}
