import type { LogLine, ServerStatus } from './server';

/** What the server pushes over Server-Sent Events (GET /api/events). */
export type LiveEvent =
  /** Sent once when the stream opens. */
  | { kind: 'hello' }
  | { kind: 'status'; status: ServerStatus }
  /** New console lines; only sent to users with the `console` permission. */
  | { kind: 'log'; lines: LogLine[] }
  /** Something in an area changed (refetch it). */
  | { kind: 'changed'; area: LiveArea }
  /** My account (preferences, role, permissions) changed. */
  | { kind: 'me' };

export type LiveArea = 'users' | 'settings' | 'players' | 'worlds' | 'addons' | 'updates' | 'activity' | 'schedule';

/** Each browser tab sends a random id, so it is not told about its own changes. */
export const TAB_HEADER = 'x-bedrock-tab';
