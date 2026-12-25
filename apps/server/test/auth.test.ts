import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { client, makeApp } from './helpers';

let app: FastifyInstance;
afterEach(async () => {
  await app?.close();
});

describe('registration', () => {
  it('makes the first user admin; later users can only look', async () => {
    ({ app } = await makeApp());
    expect((await client(app).get('/api/auth/status')).json()).toEqual({ needsSetup: true, registrationOpen: true });
    const first = await client(app).register('alice');
    expect(first.statusCode).toBe(201);
    expect(first.json().role).toBe('admin');
    expect((await client(app).register('bob')).json()).toMatchObject({ role: 'user', permissions: [] });
    expect((await client(app).get('/api/auth/status')).json().needsSetup).toBe(false);
  });

  it('only one of two simultaneous first users becomes admin', async () => {
    ({ app } = await makeApp());
    const roles = (await Promise.all([client(app).register('alice'), client(app).register('bob')])).map((r) => r.json().role);
    expect(roles.sort()).toEqual(['admin', 'user']);
  });

  it('can be closed by the environment and switched by an admin', async () => {
    ({ app } = await makeApp({ ALLOW_REGISTRATION: 'false' }));
    const admin = client(app);
    expect((await admin.register('alice')).statusCode).toBe(201);
    expect((await client(app).register('bob')).json().error).toBe('registration_disabled');
    expect((await admin.put('/api/admin/registration', { open: true })).json()).toEqual({ open: true });
    const bob = client(app);
    expect((await bob.register('bob')).statusCode).toBe(201);
    expect((await bob.put('/api/admin/registration', { open: false })).statusCode).toBe(403);
    await admin.put('/api/admin/registration', { open: false });
    expect((await client(app).get('/api/auth/status')).json().registrationOpen).toBe(false);
  });

  it('refuses taken names and bad input', async () => {
    ({ app } = await makeApp());
    await client(app).register('alice');
    expect((await client(app).register('ALICE')).statusCode).toBe(409);
    expect((await client(app).register('al ice')).json().error).toBe('username_format');
    expect((await client(app).register('carol', 'short')).json()).toMatchObject({ error: 'too_short', params: { count: 8 } });
  });
});

describe('sessions', () => {
  it('logs in, reads /api/me, logs out', async () => {
    ({ app } = await makeApp());
    await client(app).register('alice');
    const c = client(app);
    expect((await c.get('/api/me')).statusCode).toBe(401);
    expect((await c.login('alice', 'wrong-password')).statusCode).toBe(401);
    expect((await c.login('Alice')).statusCode).toBe(200);
    expect((await c.get('/api/me')).json().username).toBe('alice');
    expect((await c.post('/api/auth/logout')).statusCode).toBe(204);
    expect((await c.get('/api/me')).statusCode).toBe(401);
  });

  it('rejects changes without the CSRF header', async () => {
    ({ app } = await makeApp());
    const res = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { username: 'alice', password: 'password123' } });
    expect(res.statusCode).toBe(403);
  });

  it('changing the password logs out other sessions but keeps this one', async () => {
    ({ app } = await makeApp());
    const [a, b] = [client(app), client(app)];
    await a.register('alice');
    await b.login('alice');
    expect((await a.post('/api/me/password', { currentPassword: 'nope', newPassword: 'newpassword1' })).json().error).toBe('wrong_current_password');
    expect((await a.post('/api/me/password', { currentPassword: 'password123', newPassword: 'newpassword1' })).statusCode).toBe(204);
    expect((await a.get('/api/me')).statusCode).toBe(200);
    expect((await b.get('/api/me')).statusCode).toBe(401);
  });

  it('changing one preference keeps the others', async () => {
    ({ app } = await makeApp());
    const c = client(app);
    await c.register('alice');
    await c.patch('/api/me/prefs', { theme: 'dark' });
    expect((await c.patch('/api/me/prefs', { language: 'de' })).json().prefs).toEqual({ theme: 'dark', language: 'de' });
  });
});

describe('user management', () => {
  it('keeps at least one admin, and is for admins only', async () => {
    ({ app } = await makeApp());
    const [alice, bob] = [client(app), client(app)];
    const aliceId = (await alice.register('alice')).json().id;
    const bobId = (await bob.register('bob')).json().id;
    for (const res of [
      await bob.get('/api/admin/users'),
      await bob.post('/api/admin/users', { username: 'carol', password: 'password123' }),
      await bob.patch(`/api/admin/users/${bobId}`, { role: 'admin' }),
      await bob.delete(`/api/admin/users/${aliceId}`),
    ]) expect(res.statusCode).toBe(403);
    expect((await alice.patch(`/api/admin/users/${aliceId}`, { role: 'user' })).json().error).toBe('last_admin');
    expect((await alice.patch(`/api/admin/users/${bobId}`, { role: 'admin' })).json().role).toBe('admin');
    expect((await bob.patch(`/api/admin/users/${aliceId}`, { role: 'user' })).statusCode).toBe(200);
    expect((await alice.get('/api/admin/users')).statusCode).toBe(403);
  });

  it('creates, changes and deletes users', async () => {
    ({ app } = await makeApp({ ALLOW_REGISTRATION: 'false' }));
    const admin = client(app);
    const adminId = (await admin.register('alice')).json().id;
    const created = (await admin.post('/api/admin/users', { username: 'carol', password: 'password123', permissions: ['console', 'power', 'power'] })).json();
    expect(created.permissions).toEqual(['power', 'console']);
    const carol = client(app);
    await carol.login('carol');
    // A change of one thing leaves the others.
    expect((await admin.patch(`/api/admin/users/${created.id}`, { displayName: 'C' })).json()).toMatchObject({ displayName: 'C', role: 'user', permissions: ['power', 'console'] });
    expect((await admin.patch(`/api/admin/users/${created.id}`, { permissions: ['root'] })).statusCode).toBe(400);
    await admin.patch(`/api/admin/users/${created.id}`, { password: 'resetpassword' });
    expect((await carol.get('/api/me')).statusCode).toBe(401);
    expect((await admin.delete(`/api/admin/users/${adminId}`)).json().error).toBe('delete_self');
    expect((await admin.delete(`/api/admin/users/${created.id}`)).statusCode).toBe(204);
    expect((await admin.get('/api/admin/users')).json()).toHaveLength(1);
  });
});
