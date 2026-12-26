import { eq } from 'drizzle-orm';
import type { BackupSettings, RestartSchedule, UpdateSettings } from '@bedrock/shared';
import type { Db } from '../db';
import { settings } from '../db/schema';

interface AppSettings {
  /** Anyone may create an account (undefined: as ALLOW_REGISTRATION says). */
  registrationOpen: boolean;
  /** Someone accepted the Minecraft EULA in the web app. */
  eulaAccepted: boolean;
  /** The Minecraft server should be running: false after someone stopped it, also across restarts of the container. */
  shouldRun: boolean;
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
