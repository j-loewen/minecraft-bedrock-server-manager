import type { FastifyBaseLogger } from 'fastify';
import { DEFAULT_RESTART_SCHEDULE, type RestartSchedule, type RestartScheduleDto } from '@bedrock/shared';
import type { BedrockService } from '../bedrock/service';
import type { Db } from '../db';
import { HttpError } from '../lib/errors';
import type { LiveHub } from '../live/hub';
import type { ActivityLog } from './activity';
import { getSetting, setSetting } from './settings';

const TICK_MS = 10_000;
const MINUTE = 60_000;
/** Players are told this many minutes before. */
const WARN_AT = [1, 5, 10];
/** Later than this (a backup took long, the machine slept), the restart is left out. */
const TOO_LATE_MS = 15 * MINUTE;

/** The next time of a schedule after `from`, in local time. */
export function nextRestart({ enabled, time, days }: RestartSchedule, from: Date): Date | null {
  if (!enabled) return null;
  const [hour, minute] = time.split(':').map(Number) as [number, number];
  for (let day = 0; day <= 7; day++) {
    const at = new Date(from.getFullYear(), from.getMonth(), from.getDate() + day, hour, minute);
    if (at > from && days.includes(at.getDay())) return at;
  }
  return null;
}

/** Restarts the Minecraft server at the times chosen. */
export class RestartScheduler {
  private next: Date | null;
  private lastWarning = Infinity;
  private timer: NodeJS.Timeout;

  constructor(
    private db: Db,
    private live: LiveHub,
    private bedrock: BedrockService,
    private activity: ActivityLog,
    private logger: FastifyBaseLogger,
  ) {
    this.next = nextRestart(this.settings(), new Date());
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.timer.unref();
  }

  close() {
    clearInterval(this.timer);
  }

  private settings = (): RestartSchedule => getSetting(this.db, 'restartSchedule') ?? DEFAULT_RESTART_SCHEDULE;

  status = (): RestartScheduleDto => ({
    ...this.settings(),
    next: this.next?.toISOString() ?? null,
    // Undefined when the system's zone is newer than Node's data.
    timeZone: (Intl.DateTimeFormat().resolvedOptions().timeZone as string | undefined) ?? null,
    clock: [new Date().getHours(), new Date().getMinutes()].map((n) => String(n).padStart(2, '0')).join(':'),
  });

  save(settings: RestartSchedule, now = new Date()) {
    setSetting(this.db, 'restartSchedule', settings);
    this.plan(now);
  }

  private plan(now: Date) {
    this.next = nextRestart(this.settings(), now);
    this.lastWarning = Infinity;
    this.live.publish({ kind: 'changed', area: 'schedule' });
  }

  tick(now = new Date()) {
    if (!this.next) return;
    const { state, players } = this.bedrock.status();
    const { whenPlaying } = this.settings();
    const left = this.next.getTime() - now.getTime();
    if (left > 0) {
      const due = WARN_AT.find((m) => left <= m * MINUTE);
      if (due === undefined || due >= this.lastWarning || whenPlaying !== 'warn' || state !== 'running' || !players.length) return;
      this.lastWarning = due;
      const minutes = Math.ceil(left / MINUTE);
      this.bedrock.say(`The server restarts in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`);
      return;
    }
    // A server that is off stays off.
    if (state !== 'running' || -left > TOO_LATE_MS) return this.plan(now);
    if (players.length && whenPlaying === 'skip') {
      this.activity.record('schedule_skipped', { count: players.length });
      return this.plan(now);
    }
    try {
      this.bedrock.restart();
    } catch (err) {
      // A backup or another change is running: tried again with the next tick.
      if (!(err instanceof HttpError)) this.logger.error({ err }, 'the scheduled restart failed');
      return;
    }
    this.activity.record('schedule_restarted');
    this.plan(now);
  }
}
