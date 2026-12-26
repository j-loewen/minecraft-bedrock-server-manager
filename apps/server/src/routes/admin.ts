import type { FastifyInstance } from 'fastify';
import { adminCreateUserSchema, adminUpdateUserSchema, registrationSchema, type RegistrationDto } from '@bedrock/shared';
import type { AppConfig } from '../config';
import type { Db } from '../db';
import { deleteUserSessions } from '../auth/sessions';
import { parse } from '../lib/errors';
import { publishChange, publishMe } from '../live/hub';
import { requireAdmin } from '../plugins/auth';
import { logActivity } from '../services/activity';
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
    logActivity(req, 'user_created', { name: user.username });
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
    if (input.password) logActivity(req, 'user_password', { name: updated.username });
    if (input.role || input.permissions || input.displayName) {
      const access = updated.role === 'admin' ? 'admin' : updated.permissions.join(', ') || '-';
      logActivity(req, 'user_changed', { name: updated.username, access });
    }
    publishMe(req, updated.id);
    if (input.role || input.permissions || input.password) app.live.endUser(updated.id);
    publishChange(req, 'users');
    return toUserDto(updated);
  });

  app.delete<{ Params: { id: string } }>('/api/admin/users/:id', async (req, reply) => {
    const { user: me } = requireAdmin(req);
    const name = listUsers(db).find((u) => u.id === req.params.id)?.username ?? '';
    adminDeleteUser(db, req.params.id, me.id);
    logActivity(req, 'user_deleted', { name });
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
    logActivity(req, open ? 'registration_opened' : 'registration_closed');
    return { open };
  });
}
