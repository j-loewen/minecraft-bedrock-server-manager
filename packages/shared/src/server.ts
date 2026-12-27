import { z } from 'zod';
import { rule, type ErrorInfo } from './errors';

export const SERVER_STATES = ['not_installed', 'installing', 'stopped', 'starting', 'running', 'stopping', 'crashed'] as const;
export type ServerState = (typeof SERVER_STATES)[number];

export interface OnlinePlayer {
  name: string;
  xuid: string;
  since: string;
}

/** Everything the dashboard shows. Visible to every signed-in user. */
export interface ServerStatus {
  state: ServerState;
  /** Installed version, e.g. "1.26.71.1". */
  version: string | null;
  serverName: string;
  worldName: string;
  port: number;
  maxPlayers: number;
  /** Only players on the allowlist may join. */
  allowList: boolean;
  /** How many are on it, also while it is off. */
  allowListCount: number;
  players: OnlinePlayer[];
  /** When the running server was started. */
  startedAt: string | null;
  /** While installing: share of the download done (0 to 1), null when unknown. */
  progress: number | null;
  /** Settings were changed that the running server only reads when it starts. */
  restartNeeded: boolean;
  /** Why the last installation or start failed. */
  error: ErrorInfo | null;
  /** After a crash: when it is started again (null: it is not). */
  restartAt: string | null;
  /** EULA=TRUE is set on the container: no need to ask. */
  eulaAccepted: boolean;
}

/** Text that goes into one line of a file or the server's console. */
// eslint-disable-next-line no-control-regex
const oneLine = (v: string) => !/[\u0000-\u001f\u007f\u2028\u2029]/.test(v);

export const serverNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine((v) => oneLine(v) && !v.includes(';'), rule('A server name cannot contain semicolons or line breaks', 'server_name_format'));

/** First set-up: accept the EULA, choose the basics, download and start the server. */
export const setupSchema = z.object({
  acceptEula: z.boolean(),
  serverName: serverNameSchema,
  /** true: only players on the allowlist can join. */
  allowList: z.boolean(),
});
export type SetupInput = z.infer<typeof setupSchema>;

export const commandSchema = z.object({
  command: z
    .string()
    .trim()
    .min(1)
    .max(1000)
    .refine(oneLine, rule('A command is a single line', 'single_line')),
});
export type CommandInput = z.infer<typeof commandSchema>;

/** What the quick actions need to know. */
export interface QuickActionsDto {
  /** The world's game rules as the server lists them, e.g. pvp → "true"; null: it did not tell. */
  rules: Record<string, string> | null;
  /** Time and weather can only be changed with cheats. */
  cheats: boolean;
}

export interface LogLine {
  /** Counts up; starts again when the app restarts. */
  id: number;
  at: string;
  /** server: printed by Minecraft · command: typed by a user · app: a note from this app. */
  kind: 'server' | 'command' | 'app';
  level: 'info' | 'warn' | 'error';
  text: string;
  /** Who typed the command. */
  user?: string;
}

/** How many log lines the server keeps, and the web app shows. */
export const LOG_LIMIT = 2000;

export const CHECK_IDS = ['network', 'join', 'game', 'lan', 'allowlist'] as const;
export type CheckId = (typeof CHECK_IDS)[number];

/** One line of the connection check. The text is `checks.<id>.<result>` in the web app. */
export interface ConnectionCheck {
  id: CheckId;
  status: 'ok' | 'warn' | 'error' | 'unknown';
  /** Which of the check's texts applies. */
  result: string;
  params?: Record<string, string | number>;
}

export interface ConnectionReport {
  /** The machine's addresses in the network, for joining by address. */
  addresses: string[];
  port: number;
  checks: ConnectionCheck[];
}
