import { eq } from 'drizzle-orm';
import type { BackupSettings, RestartSchedule, UpdateSettings } from '@bedrock/shared';
import type { Db } from '../db';
import { settings } from '../db/schema';

/** Settings in server.properties that belong to a world (WORLD_SETTINGS in service.ts). */
export type WorldSettings = Partial<Record<'difficulty' | 'allow-cheats', string>>;

interface AppSettings {
  /** Anyone may create an account (undefined: as ALLOW_REGISTRATION says). */
  registrationOpen: boolean;
  /** Someone accepted the Minecraft EULA in the web app. */
  eulaAccepted: boolean;
  /** The Minecraft server should be running: false after someone stopped it, also across restarts of the container. */
  shouldRun: boolean;
  /** Of worlds that are not active, by name. Those of the active one are in server.properties. */
  worldSettings: Record<string, WorldSettings>;
  /** Web pages of packs, by the pack's id. */
  packLinks: Record<string, string>;
  backups: BackupSettings;
  updates: UpdateSettings;
  restartSchedule: RestartSchedule;
}

export function getSetting<K extends keyof AppSettings>(db: Db, key: K): AppSettings[K] | undefined {
  return db.select().from(settings).where(eq(settings.key, key)).get()?.value as AppSettings[K] | undefined;
}

export function setSetting<K extends keyof AppSettings>(db: Db, key: K, value: AppSettings[K]) {
  db.insert(settings).values({ key, value }).onConflictDoUpdate({ target: settings.key, set: { value } }).run();
}
