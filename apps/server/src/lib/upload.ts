import type { Readable } from 'node:stream';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AppConfig } from '../config';
import { badRequest, HttpError } from './errors';

/** Uploads are streamed to disk, by the handler and only after it checked who sends them. */
export const acceptUploads = (app: FastifyInstance) => app.addContentTypeParser('application/octet-stream', (_req, payload, done) => done(null, payload));

export function uploadBody(req: FastifyRequest, config: AppConfig): Readable {
  if (Number(req.headers['content-length']) > config.maxUploadBytes) throw new HttpError(413, 'too_large', 'The file is too large');
  const body = req.body as Readable | undefined;
  if (typeof body?.pipe !== 'function') throw badRequest('Send the file as application/octet-stream');
  return body;
}
