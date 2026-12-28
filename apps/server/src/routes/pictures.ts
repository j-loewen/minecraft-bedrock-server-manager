import fs from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { PICTURE_MAX_BYTES, pictureNameSchema, setPicturesSchema } from '@bedrock/shared';
import type { PictureService } from '../bedrock/pictures';
import { parse } from '../lib/errors';
import { uploadBody } from '../lib/upload';
import { requirePermission } from '../plugins/auth';
import { logActivity } from '../services/activity';

type World = { Params: { name: string } };
type Picture = { Params: { name: string; id: string } };

/** Pictures that players hang on walls. Part of the permission for worlds. */
export async function pictureRoutes(app: FastifyInstance, { pictures }: { pictures: PictureService }) {
  app.get<World>('/api/worlds/:name/pictures', async (req) => {
    requirePermission(req, 'worlds');
    return pictures.read(req.params.name);
  });

  app.put<World>('/api/worlds/:name/pictures', async (req) => {
    requirePermission(req, 'worlds');
    const { name } = req.params;
    const { on } = parse(setPicturesSchema, req.body);
    if (await pictures.setOn(name, on)) logActivity(req, on ? 'pictures_on' : 'pictures_off', { name });
    return pictures.read(name);
  });

  app.post<World>('/api/worlds/:name/pictures/upload', async (req, reply) => {
    requirePermission(req, 'worlds');
    const { name: picture } = parse(pictureNameSchema, req.query);
    const { name } = req.params;
    await pictures.add(name, picture, uploadBody(req, PICTURE_MAX_BYTES));
    logActivity(req, 'picture_added', { name, picture });
    return reply.code(201).send(pictures.read(name));
  });

  app.patch<Picture>('/api/worlds/:name/pictures/:id', async (req) => {
    requirePermission(req, 'worlds');
    const { name, id } = req.params;
    const { name: picture } = parse(pictureNameSchema, req.body);
    await pictures.rename(name, Number(id), picture);
    logActivity(req, 'picture_renamed', { name, picture });
    return pictures.read(name);
  });

  app.delete<Picture>('/api/worlds/:name/pictures/:id', async (req) => {
    requirePermission(req, 'worlds');
    const { name, id } = req.params;
    logActivity(req, 'picture_deleted', { name, picture: await pictures.remove(name, Number(id)) });
    return pictures.read(name);
  });

  app.get<Picture>('/api/worlds/:name/pictures/:id/image', async (req, reply) => {
    requirePermission(req, 'worlds');
    const { file, type } = pictures.image(req.params.name, Number(req.params.id));
    // Another world can get this name, with other pictures.
    return reply.header('content-type', `image/${type}`).header('cache-control', 'private, max-age=60').send(fs.createReadStream(file));
  });
}
