import fs from 'node:fs';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { backupSettingsSchema, createWorldSchema, nameWorldSchema, uploadWorldSchema, worldOptionsSchema } from '@bedrock/shared';
import type { WorldService } from '../bedrock/worlds';
import type { AppConfig } from '../config';
import { parse } from '../lib/errors';
import { uploadBody } from '../lib/upload';
import { requirePermission } from '../plugins/auth';
import { logActivity } from '../services/activity';

type World = { Params: { name: string } };
type Backup = { Params: { id: string } };

function sendFile(reply: FastifyReply, file: string, name: string) {
  const ascii = name.replace(/[^\x20-\x7e]|["\\%]/g, '_');
  return reply
    .header('content-type', 'application/octet-stream')
    .header('content-length', fs.statSync(file).size)
    .header('content-disposition', `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`)
    .send(fs.createReadStream(file));
}

/**
 * Worlds and backups. Changes answer when they are done, which can take a while; everyone who
 * looks at the page learns about them from the live stream.
 */
export async function worldRoutes(app: FastifyInstance, { config, worlds }: { config: AppConfig; worlds: WorldService }) {
  app.get('/api/worlds', async (req) => {
    requirePermission(req, 'worlds');
    return worlds.list();
  });

  app.post('/api/worlds', async (req, reply) => {
    requirePermission(req, 'worlds');
    const { name, seed } = parse(createWorldSchema, req.body);
    await worlds.create(name, seed);
    logActivity(req, 'world_created', { name });
    return reply.code(201).send({ name });
  });

  app.post('/api/worlds/upload', async (req, reply) => {
    requirePermission(req, 'worlds');
    const input = parse(uploadWorldSchema, req.query);
    const name = await worlds.upload(uploadBody(req, config.maxUploadBytes), input);
    logActivity(req, input.replace ? 'world_replaced' : 'world_uploaded', { name });
    return reply.code(201).send({ name });
  });

  app.get<World>('/api/worlds/:name/download', async (req, reply) => {
    requirePermission(req, 'worlds');
    const { file, done } = await worlds.export(req.params.name);
    logActivity(req, 'world_downloaded', { name: req.params.name });
    if (reply.raw.destroyed) return done();
    reply.raw.once('close', done);
    return sendFile(reply, file, `${req.params.name}.mcworld`);
  });

  app.get<World>('/api/worlds/:name/options', async (req) => {
    requirePermission(req, 'worlds');
    return worlds.options(req.params.name);
  });

  app.patch<World>('/api/worlds/:name/options', async (req) => {
    requirePermission(req, 'worlds');
    const { name } = req.params;
    const changes = await worlds.setOptions(name, parse(worldOptionsSchema, req.body));
    if (changes.length) logActivity(req, 'world_options', { name, changes: changes.join(', ').slice(0, 1000) });
    return worlds.options(name);
  });

  app.post<World>('/api/worlds/:name/activate', async (req, reply) => {
    requirePermission(req, 'worlds');
    await worlds.switchTo(req.params.name);
    logActivity(req, 'world_switched', { name: req.params.name });
    return reply.code(204).send();
  });

  app.post<World>('/api/worlds/:name/rename', async (req, reply) => {
    requirePermission(req, 'worlds');
    const { name } = parse(nameWorldSchema, req.body);
    await worlds.rename(req.params.name, name);
    logActivity(req, 'world_renamed', { name: req.params.name, to: name });
    return reply.code(204).send();
  });

  app.post<World>('/api/worlds/:name/duplicate', async (req, reply) => {
    requirePermission(req, 'worlds');
    const { name } = parse(nameWorldSchema, req.body);
    await worlds.duplicate(req.params.name, name);
    logActivity(req, 'world_duplicated', { name: req.params.name, to: name });
    return reply.code(204).send();
  });

  app.post<World>('/api/worlds/:name/backup', async (req, reply) => {
    requirePermission(req, 'worlds');
    await worlds.backup(req.params.name);
    logActivity(req, 'backup_made', { name: req.params.name });
    return reply.code(204).send();
  });

  app.delete<World>('/api/worlds/:name', async (req, reply) => {
    requirePermission(req, 'worlds');
    await worlds.remove(req.params.name);
    logActivity(req, 'world_deleted', { name: req.params.name });
    return reply.code(204).send();
  });

  app.put('/api/backups/settings', async (req, reply) => {
    requirePermission(req, 'worlds');
    await worlds.saveSettings(parse(backupSettingsSchema, req.body));
    logActivity(req, 'backup_settings');
    return reply.code(204).send();
  });

  app.get<Backup>('/api/backups/:id/download', async (req, reply) => {
    requirePermission(req, 'worlds');
    const { file, backup } = worlds.backupFile(req.params.id);
    logActivity(req, 'backup_downloaded', { name: backup.world, made: backup.createdAt });
    return sendFile(reply, file, req.params.id);
  });

  app.post<Backup>('/api/backups/:id/restore', async (req, reply) => {
    requirePermission(req, 'worlds');
    const { backup } = worlds.backupFile(req.params.id);
    await worlds.restore(req.params.id);
    logActivity(req, 'backup_restored', { name: backup.world, made: backup.createdAt });
    return reply.code(204).send();
  });

  app.delete<Backup>('/api/backups/:id', async (req, reply) => {
    requirePermission(req, 'worlds');
    const { backup } = worlds.backupFile(req.params.id);
    await worlds.deleteBackup(req.params.id);
    logActivity(req, 'backup_deleted', { name: backup.world, made: backup.createdAt });
    return reply.code(204).send();
  });
}
