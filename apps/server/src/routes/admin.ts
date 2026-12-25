import type { FastifyInstance } from 'fastify';
import { adminCreateUserSchema, adminUpdateUserSchema, registrationSchema, type RegistrationDto } from '@bedrock/shared';
import type { AppConfig } from '../config';
import type { Db } from '../db';
import { deleteUserSessions } from '../auth/sessions';
import { parse } from '../lib/errors';
import { publishChange, publishMe } from '../live/hub';
import { requireAdmin } from '../plugins/auth';
import { setSetting } from '../services/settings';
import { adminCreateUser, adminDeleteUser, adminUpdateUser, isRegistrationOpen, listUsers, toUserDto } from '../services/users';

/** User management: admins only, there is no permission for it. */
export async function adminRoutes(app: FastifyInstance, { db, config }: { db: Db; config: AppConfig }) {
  app.get('/api/admin/users', async (req) => {
    requireAdmin(req);
    return listUsers(db).map(toUserDto);
  });

  app.post('/api/admin/users', async (req, reply) => {
    requireAdmin(req);
    const user = await adminCreateUser(db, parse(adminCreateUserSchema, req.body));
    publishChange(req, 'users');
    return reply.code(201).send(toUserDto(user));
  });

  app.patch<{ Params: { id: string } }>('/api/admin/users/:id', async (req) => {
    const { user: me } = requireAdmin(req);
    const input = parse(adminUpdateUserSchema, req.body);
    const updated = await adminUpdateUser(db, req.params.id, input);
    if (input.password) {
      // Resetting a password logs that user out everywhere (keep the admin's own session).
      deleteUserSessions(db, updated.id, updated.id === me.id ? (req.sessionToken ?? undefined) : undefined);
    }
    publishMe(req, updated.id);
    if (input.role || input.permissions || input.password) app.live.endUser(updated.id);
    publishChange(req, 'users');
    return toUserDto(updated);
  });

  app.delete<{ Params: { id: string } }>('/api/admin/users/:id', async (req, reply) => {
    const { user: me } = requireAdmin(req);
    adminDeleteUser(db, req.params.id, me.id);
    app.live.endUser(req.params.id);
    publishChange(req, 'users');
    return reply.code(204).send();
  });

  // ---- May anyone create an account?
  app.get('/api/admin/registration', async (req): Promise<RegistrationDto> => {
    requireAdmin(req);
    return { open: isRegistrationOpen(db, config) };
  });

  app.put('/api/admin/registration', async (req): Promise<RegistrationDto> => {
    requireAdmin(req);
    const { open } = parse(registrationSchema, req.body);
    setSetting(db, 'registrationOpen', open);
    return { open };
  });
}
