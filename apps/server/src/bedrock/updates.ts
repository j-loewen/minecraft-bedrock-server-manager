import path from 'node:path';
import type { FastifyBaseLogger } from 'fastify';
import { DEFAULT_UPDATE_SETTINGS, type UpdateSettings, type UpdatesDto } from '@bedrock/shared';
import type { AppConfig } from '../config';
import type { Db } from '../db';
import { conflict, HttpError } from '../lib/errors';
import type { LiveHub } from '../live/hub';
import type { ActivityLog } from '../services/activity';
import { getSetting, setSetting } from '../services/settings';
import { applyRelease, compareVersions, installedVersion, latestRelease, prepareRelease, releaseOf, type Release } from './installer';
import type { BedrockService } from './service';
import type { WorldService } from './worlds';

const CHECK_EVERY_MS = 6 * 3_600_000;
const TICK_MS = 5 * 60_000;

/** Looks for new versions of the Minecraft server and installs them. */
export class UpdateService {
  private latest: Release | null = null;
  private checkedAt: Date | null = null;
  private task: UpdatesDto['task'] = null;
  private error: UpdatesDto['error'] = null;
  private stop = new AbortController();
  private timers: NodeJS.Timeout[];
  /** A version that failed to install by itself is not tried again and again. */
  private failedVersion: string | null = null;

  constructor(
    private config: AppConfig,
    private db: Db,
    private live: LiveHub,
    private bedrock: BedrockService,
    private worlds: WorldService,
    private logger: FastifyBaseLogger,
    private activity: ActivityLog,
  ) {
    const tick = () => void this.tick().catch((err: unknown) => this.logger.error({ err }, 'looking for updates failed'));
    this.timers = [setTimeout(tick, 60_000), setInterval(tick, TICK_MS)];
    for (const timer of this.timers) timer.unref();
  }

  close() {
    for (const timer of this.timers) clearInterval(timer);
    this.stop.abort();
  }

  private publish = () => this.live.publish({ kind: 'changed', area: 'updates' });
  settings = (): UpdateSettings => getSetting(this.db, 'updates') ?? DEFAULT_UPDATE_SETTINGS;

  saveSettings(settings: UpdateSettings) {
    setSetting(this.db, 'updates', settings);
    this.failedVersion = null;
    this.publish();
  }

  private available(): boolean {
    const installed = installedVersion(this.config.serverDir);
    return Boolean(this.latest && installed && compareVersions(this.latest.version, installed) > 0);
  }

  status = (): UpdatesDto => ({
    installed: installedVersion(this.config.serverDir),
    latest: this.latest?.version ?? null,
    available: this.available(),
    checkedAt: this.checkedAt?.toISOString() ?? null,
    settings: this.settings(),
    task: this.task,
    error: this.error,
  });

  private fail(err: unknown) {
    if (this.stop.signal.aborted) return;
    this.error = err instanceof HttpError ? { code: err.code, params: err.params } : { code: 'internal' };
    if (!(err instanceof HttpError)) this.logger.error({ err }, 'an update failed');
  }

  async check() {
    try {
      this.latest = await latestRelease(this.config, this.stop.signal);
      if (!this.task) this.error = null;
    } catch (err) {
      this.fail(err);
    }
    this.checkedAt = new Date();
    this.publish();
  }

  /** Runs by the clock. */
  async tick(now = new Date()) {
    if (this.task || !installedVersion(this.config.serverDir)) return;
    if (!this.checkedAt || now.getTime() - this.checkedAt.getTime() >= CHECK_EVERY_MS) await this.check();
    const { auto, hour } = this.settings();
    if (!auto || now.getHours() !== hour || !this.available() || this.latest!.version === this.failedVersion) return;
    const { state, players } = this.bedrock.status();
    if (players.length || !['running', 'stopped', 'crashed'].includes(state)) return;
    await this.install({ onlyIfEmpty: true });
  }

  /** Throws at once if it is not possible; the promise in `done` settles when all is over, and never rejects. */
  start(version: string | undefined, user: string): { done: Promise<void> } {
    this.bedrock.assertInstalled();
    if (this.task) throw conflict('An update is running already', 'busy');
    return { done: this.install({ version, user }) };
  }

  private async install({ version, user = null, onlyIfEmpty = false }: { version?: string; user?: string | null; onlyIfEmpty?: boolean }) {
    this.error = null;
    this.task = { version: version ?? this.latest?.version ?? '', step: 'downloading', progress: null };
    this.publish();
    const { signal } = this.stop;
    let target = version;
    try {
      const release = version ? releaseOf(version) : await latestRelease(this.config, signal);
      if (!version) this.latest = release;
      target = release.version;
      this.task = { version: target, step: 'downloading', progress: null };
      this.bedrock.note(`Updating the Minecraft server to ${target}`);
      let sentAt = 0;
      await this.worlds.withWorkDir(async (work) => {
        // The server goes on while this takes time.
        const staging = await prepareRelease(release, work, signal, (progress) => {
          this.task = { version: release.version, step: progress === null ? 'installing' : 'downloading', progress };
          if (progress !== null && Date.now() - sentAt < 1000) return;
          sentAt = Date.now();
          this.publish();
        });
        await this.worlds.exclusive(async () => {
          signal.throwIfAborted();
          if (onlyIfEmpty && this.bedrock.status().players.length) {
            // Someone came in the meantime: next time.
            this.bedrock.note('The update waits until nobody is playing');
            return;
          }
          await this.apply(staging, release.version, path.join(work, 'old'));
          this.activity.record('update_installed', { version: release.version }, user);
        });
      });
    } catch (err) {
      this.failedVersion = target ?? null;
      this.fail(err);
      if (signal.aborted) return;
      this.activity.record('update_failed', { version: target ?? '' }, user);
      this.bedrock.note(`The update failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      this.task = null;
      this.publish();
    }
  }

  private async apply(staging: string, version: string, old: string) {
    const world = this.bedrock.activeWorld();
    let backup: string | undefined;
    let undo = () => {};
    await this.bedrock.whileStopped(
      async () => {
        // A newer version changes worlds in a way that older ones can't read.
        if (this.worlds.names().includes(world)) backup = await this.worlds.makeBackup(world, 'before-update');
        undo = applyRelease(staging, this.config.serverDir, version, old);
      },
      async () => {
        undo();
        if (backup) await this.worlds.putBack(world, backup);
      },
      'update_start_failed',
    );
    this.bedrock.note(`Minecraft server ${version} is installed`);
  }
}
