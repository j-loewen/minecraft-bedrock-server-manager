import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { DEFAULT_RESTART_SCHEDULE, type ActivityPage, type RestartSchedule } from '@bedrock/shared';
import { nextRestart } from '../src/services/restart-schedule';
import { client, makeApp, SETUP, waitFor, waitForState } from './helpers';

let app: FastifyInstance;
let admin: ReturnType<typeof client>;
afterEach(async () => {
  await app?.close();
});

async function start() {
  ({ app } = await makeApp());
  admin = client(app);
  await admin.register('alice');
  await admin.post('/api/server/setup', SETUP);
  await waitForState(app, 'running');
}
const log = async (query = '') => (await admin.get(`/api/activity${query}`)).json<ActivityPage>();
const join = async () => {
  await admin.post('/api/console', { command: 'join Alex 222' });
  await waitFor(() => app.bedrock.status().players.length === 1);
};

describe('activity log', () => {
  it('tells who did what', async () => {
    await start();
    const bob = client(app);
    const { id } = (await bob.register('bob')).json();
    await admin.patch(`/api/admin/users/${id}`, { permissions: ['settings', 'console'] });
    await bob.patch('/api/settings', { changes: { difficulty: 'hard', gamemode: 'survival' } });
    await bob.patch('/api/settings', { changes: { difficulty: 'hard' } });
    await bob.post('/api/console', { command: 'crash' });
    await waitFor(async () => (await log()).entries.some((e) => e.action === 'server_crashed'));
    const { entries } = await log();
    expect(entries.map(({ user, action, params }) => [user, action, params])).toEqual([
      [null, 'server_crashed', { reason: 'code 139' }],
      ['bob', 'command', { command: 'crash' }],
      ['bob', 'settings_changed', { changes: 'difficulty=hard' }],
      ['alice', 'user_changed', { name: 'bob', access: 'settings, console' }],
      ['bob', 'user_registered', {}],
      ['alice', 'server_installed', {}],
      ['alice', 'user_registered', {}],
    ]);
    // What did not work is not in it; and only admins see it.
    await admin.post('/api/worlds', { name: '../x' });
    expect((await log()).entries).toHaveLength(7);
    expect((await bob.get('/api/activity')).statusCode).toBe(403);
    await admin.delete(`/api/admin/users/${id}`);
    expect((await log()).entries[0]).toMatchObject({ action: 'user_deleted', params: { name: 'bob' } });
    expect((await log()).entries[2]).toMatchObject({ user: 'bob' });
  });

  it('comes in pages', async () => {
    ({ app } = await makeApp());
    admin = client(app);
    await admin.register('alice');
    for (let i = 0; i < 60; i++) app.activity.record('command', { command: String(i) });
    const first = await log();
    expect([first.entries.length, first.more, first.entries[0]!.params.command]).toEqual([50, true, '59']);
    const second = await log(`?before=${first.entries.at(-1)!.id}`);
    expect([second.entries.length, second.more]).toEqual([11, false]);
    expect((await admin.get('/api/activity?before=x')).statusCode).toBe(400);
  });
});

describe('scheduled restarts', () => {
  const daily: RestartSchedule = { ...DEFAULT_RESTART_SCHEDULE, enabled: true, time: '04:00' };
  // A Wednesday.
  const at = (h: number, m = 0, s = 0) => new Date(2030, 0, 2, h, m, s);
  const said = () => app.bedrock.logLines().filter((l) => l.text.startsWith('say ')).map((l) => l.text);
  const done = async () => (await log()).entries.filter((e) => e.action.startsWith('schedule_')).map((e) => e.action);

  it('know their next time', () => {
    expect(nextRestart(daily, at(3))).toEqual(at(4));
    expect(nextRestart(daily, at(4))).toEqual(new Date(2030, 0, 3, 4));
    expect(nextRestart({ ...daily, days: [3] }, at(5))).toEqual(new Date(2030, 0, 9, 4));
    expect(nextRestart({ ...daily, days: [1] }, at(3))).toEqual(new Date(2030, 0, 7, 4));
    expect(nextRestart({ ...daily, enabled: false }, at(3))).toBeNull();
  });

  it('warn players, then restart once', async () => {
    await start();
    await join();
    app.schedule.save(daily, at(3));
    for (const time of [at(3, 40), at(3, 50), at(3, 50, 10), at(3, 55), at(3, 59), at(3, 59, 30)]) app.schedule.tick(time);
    expect(said()).toEqual([10, 5, 1].map((n) => `say The server restarts in ${n} minute${n > 1 ? 's' : ''}.`));
    const { startedAt } = app.bedrock.status();
    app.schedule.tick(at(4, 0, 5));
    await waitFor(() => app.bedrock.status(), (s) => s.state === 'running' && s.startedAt !== startedAt);
    app.schedule.tick(at(4, 0, 15));
    expect(app.bedrock.status().state).toBe('running');
    expect(await done()).toEqual(['schedule_restarted']);
    expect(app.schedule.status().next).toBe(new Date(2030, 0, 3, 4).toISOString());
  });

  it('are left out when someone plays, if chosen, and when the server is off', async () => {
    await start();
    await join();
    app.schedule.save({ ...daily, whenPlaying: 'skip' }, at(3));
    app.schedule.tick(at(3, 59));
    app.schedule.tick(at(4));
    expect([app.bedrock.status().state, said()]).toEqual(['running', []]);
    expect(await done()).toEqual(['schedule_skipped']);
    await admin.post('/api/server/stop');
    await waitForState(app, 'stopped');
    app.schedule.save(daily, at(3));
    app.schedule.tick(at(4));
    expect(app.bedrock.status().state).toBe('stopped');
  });

  it('wait for a backup to end', async () => {
    await start();
    app.schedule.save(daily, at(3));
    let end = () => {};
    const work = app.worlds.exclusive(() => new Promise<void>((r) => (end = r)));
    await new Promise((r) => setTimeout(r, 20));
    app.schedule.tick(at(4));
    expect(app.bedrock.status().state).toBe('running');
    end();
    await work;
    app.schedule.tick(at(4, 1));
    expect(app.bedrock.status().state).toBe('stopping');
    await waitForState(app, 'running');
  });

  it('are saved through the API', async () => {
    ({ app } = await makeApp());
    admin = client(app);
    await admin.register('alice');
    expect((await admin.get('/api/server/schedule')).json()).toMatchObject({ enabled: false, next: null, clock: expect.stringMatching(/^\d\d:\d\d$/) });
    const saved = (await admin.put('/api/server/schedule', { ...daily, days: [5, 1, 5] })).json();
    expect(saved).toMatchObject({ enabled: true, days: [1, 5] });
    expect(new Date(saved.next).getHours()).toBe(4);
    for (const bad of [{ time: '25:00' }, { days: [] }, { days: [7] }]) expect((await admin.put('/api/server/schedule', { ...daily, ...bad })).statusCode).toBe(400);
  });
});
