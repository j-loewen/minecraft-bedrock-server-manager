import fs from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { packLinkSchema, scriptConfigSchema, uploadAddonSchema, worldPacksSchema } from '@bedrock/shared';
import type { AddonService } from '../bedrock/addons';
import type { AppConfig } from '../config';
import { parse } from '../lib/errors';
import { uploadBody } from '../lib/upload';
import { requirePermission } from '../plugins/auth';
import { logActivity } from '../services/activity';

type Id = { Params: { id: string } };

/** Behavior and resource packs. Part of the permission for worlds. */
export async function addonRoutes(app: FastifyInstance, { config, addons }: { config: AppConfig; addons: AddonService }) {
  app.get('/api/addons', async (req) => {
    requirePermission(req, 'worlds');
    return addons.read();
  });

  app.post('/api/addons/upload', async (req, reply) => {
    requirePermission(req, 'worlds');
    const { world } = parse(uploadAddonSchema, req.query);
    const names = await addons.upload(uploadBody(req, config.maxUploadBytes), world);
    logActivity(req, 'addon_installed', { names: names.join(', ') });
    return reply.code(201).send({ names });
  });

  app.put<{ Params: { world: string } }>('/api/addons/worlds/:world', async (req) => {
    requirePermission(req, 'worlds');
    await addons.setWorldPacks(req.params.world, parse(worldPacksSchema, req.body));
    logActivity(req, 'addons_changed', { name: req.params.world });
    return addons.read();
  });

  app.put('/api/addons/scripts', async (req) => {
    requirePermission(req, 'worlds');
    await addons.saveScriptConfig(parse(scriptConfigSchema, req.body));
    logActivity(req, 'scripts_changed');
    return addons.read();
  });

  app.get<Id>('/api/addons/packs/:id/icon', async (req, reply) => {
    requirePermission(req, 'worlds');
    return reply.header('content-type', 'image/png').header('cache-control', 'private, max-age=300').send(fs.createReadStream(addons.icon(req.params.id)));
  });

  app.put<Id>('/api/addons/packs/:id/link', async (req) => {
    requirePermission(req, 'worlds');
    logActivity(req, 'addon_link', { name: addons.setLink(req.params.id, parse(packLinkSchema, req.body).link) });
    return addons.read();
  });

  app.delete<Id>('/api/addons/packs/:id', async (req) => {
    requirePermission(req, 'worlds');
    logActivity(req, 'addon_deleted', { name: await addons.remove(req.params.id) });
    return addons.read();
  });
}
