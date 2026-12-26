import type { FastifyInstance, FastifyReply } from 'fastify';
import { loginSchema, registerSchema, type AuthStatus } from '@bedrock/shared';
import type { AppConfig } from '../config';
import type { Db } from '../db';
import { DUMMY_HASH, verifyPassword } from '../auth/password';
import { createSession, deleteSession } from '../auth/sessions';
import { parse, unauthorized } from '../lib/errors';
import { clearSessionCookie, setSessionCookie } from '../plugins/auth';
import { countUsers, findUserByUsername, isRegistrationOpen, registerUser, toUserDto } from '../services/users';

const authRateLimit = { rateLimit: { max: 10, timeWindow: '1 minute' } };

export async function authRoutes(app: FastifyInstance, { db, config }: { db: Db; config: AppConfig }) {
  const signIn = (reply: FastifyReply, userId: string, userAgent: string | undefined) => {
    const { token, expiresAt } = createSession(db, userId, config.sessionDays, userAgent);
    setSessionCookie(reply, config, token, expiresAt);
  };

  app.get('/api/auth/status', async (): Promise<AuthStatus> => {
    const needsSetup = countUsers(db) === 0;
    return { needsSetup, registrationOpen: needsSetup || isRegistrationOpen(db, config) };
  });

  app.post('/api/auth/register', { config: authRateLimit }, async (req, reply) => {
    const user = await registerUser(db, parse(registerSchema, req.body), config);
    signIn(reply, user.id, req.headers['user-agent']);
    app.activity.record('user_registered', {}, user.username);
    app.live.publish({ kind: 'changed', area: 'users' });
    return reply.code(201).send(toUserDto(user));
  });

  app.post('/api/auth/login', { config: authRateLimit }, async (req, reply) => {
    const input = parse(loginSchema, req.body);
    const user = findUserByUsername(db, input.username);
    const ok = await verifyPassword(user?.passwordHash ?? DUMMY_HASH, input.password);
    if (!user || !ok) throw unauthorized('Wrong username or password', 'wrong_login');
    signIn(reply, user.id, req.headers['user-agent']);
    return toUserDto(user);
  });

  app.post('/api/auth/logout', async (req, reply) => {
    if (req.sessionToken) deleteSession(db, req.sessionToken);
    clearSessionCookie(reply, config);
    return reply.code(204).send();
  });
}
