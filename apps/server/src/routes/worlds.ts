import fs from 'node:fs';
import type { Readable } from 'node:stream';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { backupSettingsSchema, createWorldSchema, nameWorldSchema, uploadWorldSchema } from '@bedrock/shared';
import type { WorldService } from '../bedrock/worlds';
import type { AppConfig } from '../config';
import { badRequest, HttpError, parse } from '../lib/errors';
import { requirePermission } from '../plugins/auth';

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
  // Uploads are streamed to disk, by the handler and only after it checked who sends them.
  app.addContentTypeParser('application/octet-stream', (_req, payload, done) => done(null, payload));

  app.get('/api/worlds', async (req) => {
    requirePermission(req, 'worlds');
    return worlds.list();
  });

  app.post('/api/worlds', async (req, reply) => {
    requirePermission(req, 'worlds');
    const { name, seed } = parse(createWorldSchema, req.body);
    await worlds.create(name, seed);
    return reply.code(201).send({ name });
  });

  app.post('/api/worlds/upload', async (req, reply) => {
    requirePermission(req, 'worlds');
    const input = parse(uploadWorldSchema, req.query);
    if (Number(req.headers['content-length']) > config.maxUploadBytes) throw new HttpError(413, 'too_large', 'The file is too large');
    const body = req.body as Readable | undefined;
    if (typeof body?.pipe !== 'function') throw badRequest('Send the file as application/octet-stream');
    return reply.code(201).send({ name: await worlds.upload(body, input) });
  });

  app.get<World>('/api/worlds/:name/download', async (req, reply) => {
    requirePermission(req, 'worlds');
    const { file, done } = await worlds.export(req.params.name);
    if (reply.raw.destroyed) return done();
    reply.raw.once('close', done);
    return sendFile(reply, file, `${req.params.name}.mcworld`);
  });

  app.post<World>('/api/worlds/:name/activate', async (req, reply) => {
    requirePermission(req, 'worlds');
    await worlds.switchTo(req.params.name);
    return reply.code(204).send();
  });

  app.post<World>('/api/worlds/:name/rename', async (req, reply) => {
    requirePermission(req, 'worlds');
    await worlds.rename(req.params.name, parse(nameWorldSchema, req.body).name);
    return reply.code(204).send();
  });

  app.post<World>('/api/worlds/:name/duplicate', async (req, reply) => {
    requirePermission(req, 'worlds');
    await worlds.duplicate(req.params.name, parse(nameWorldSchema, req.body).name);
    return reply.code(204).send();
  });

  app.post<World>('/api/worlds/:name/backup', async (req, reply) => {
    requirePermission(req, 'worlds');
    await worlds.backup(req.params.name);
    return reply.code(204).send();
  });

  app.delete<World>('/api/worlds/:name', async (req, reply) => {
    requirePermission(req, 'worlds');
    await worlds.remove(req.params.name);
    return reply.code(204).send();
  });

  app.put('/api/backups/settings', async (req, reply) => {
    requirePermission(req, 'worlds');
    await worlds.saveSettings(parse(backupSettingsSchema, req.body));
    return reply.code(204).send();
  });

  app.get<Backup>('/api/backups/:id/download', async (req, reply) => {
    requirePermission(req, 'worlds');
    return sendFile(reply, worlds.backupFile(req.params.id).file, req.params.id);
  });

  app.post<Backup>('/api/backups/:id/restore', async (req, reply) => {
    requirePermission(req, 'worlds');
    await worlds.restore(req.params.id);
    return reply.code(204).send();
  });

  app.delete<Backup>('/api/backups/:id', async (req, reply) => {
    requirePermission(req, 'worlds');
    await worlds.deleteBackup(req.params.id);
    return reply.code(204).send();
  });
}
