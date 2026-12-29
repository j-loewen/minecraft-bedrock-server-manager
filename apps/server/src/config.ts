import path from 'node:path';

export interface AppConfig {
  host: string;
  port: number;
  /** Directory holding app.db, the Minecraft server and backups. */
  dataDir: string;
  /** The Minecraft server's folder: <dataDir>/server. */
  serverDir: string;
  /** SQLite file path, or ':memory:' (tests). Defaults to <dataDir>/app.db. */
  databasePath: string;
  /** ALLOW_REGISTRATION env: the default until an admin changes it in the web app. */
  allowRegistration: boolean;
  cookieSecure: boolean;
  sessionDays: number;
  trustProxy: boolean;
  /** EULA env: the Minecraft EULA is accepted, the set-up does not ask. */
  eulaAccepted: boolean;
  /** Where to get the server archive instead of asking Mojang: http(s) address or file path. */
  bdsDownloadUrl: string | undefined;
  /** Where to get the textures of blocks instead of Mojang's examples: http(s) address or folder. Only for development and tests. */
  texturesUrl: string | undefined;
  /** Program and arguments of the Minecraft server; only changed for development and tests. */
  bdsCommand: string[];
  /** Largest world that can be uploaded (bytes); unpacked it may be four times as large. */
  maxUploadBytes: number;
  /** How long the server gets to save and stop before it is killed (ms). */
  stopTimeoutMs: number;
  /** First delay before a crashed server is started again (ms); grows with each crash. */
  restartDelayMs: number;
  /** Live-refresh stream heartbeat (ms); also how quickly a stream ends after logout. */
  liveHeartbeatMs: number;
  /** Built SPA to serve; undefined = API only (dev uses the Vite dev server). */
  webDist: string | undefined;
  logLevel: string;
}

function bool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value.trim() === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase());
}

function int(value: string | undefined, fallback: number): number {
  const n = Number.parseInt(value ?? '', 10);
  return Number.isFinite(n) ? n : fallback;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const dataDir = path.resolve(env.DATA_DIR ?? './data');
  return {
    host: env.HOST ?? '0.0.0.0',
    port: int(env.PORT, 8092),
    dataDir,
    serverDir: path.join(dataDir, 'server'),
    databasePath: env.DATABASE_PATH ?? path.join(dataDir, 'app.db'),
    allowRegistration: bool(env.ALLOW_REGISTRATION, true),
    cookieSecure: bool(env.COOKIE_SECURE, false),
    sessionDays: int(env.SESSION_DAYS, 30),
    trustProxy: bool(env.TRUST_PROXY, false),
    eulaAccepted: bool(env.EULA, false),
    bdsDownloadUrl: env.BDS_DOWNLOAD_URL?.trim() || undefined,
    texturesUrl: env.TEXTURES_URL?.trim() || undefined,
    bdsCommand: env.BDS_COMMAND ? (JSON.parse(env.BDS_COMMAND) as string[]) : ['./bedrock_server'],
    maxUploadBytes: Math.max(1, int(env.MAX_UPLOAD_GB, 8)) * 1024 ** 3,
    stopTimeoutMs: int(env.STOP_TIMEOUT_MS, 45_000),
    restartDelayMs: int(env.RESTART_DELAY_MS, 5_000),
    liveHeartbeatMs: Math.max(50, int(env.LIVE_HEARTBEAT_MS, 25_000)),
    webDist: env.WEB_DIST,
    logLevel: env.LOG_LEVEL ?? 'info',
  };
}
