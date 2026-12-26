import type { LogLine } from '@bedrock/shared';

export type LogEvent =
  | { type: 'started' }
  | { type: 'connected'; name: string; xuid: string }
  | { type: 'disconnected'; name: string; xuid: string };

/** "[2026-12-25 10:00:00:123 INFO] Server started." → level and text. The app keeps its own time. */
const PREFIX = /^\[\d{4}-\d\d-\d\d \d\d:\d\d:\d\d:\d+ ([A-Z]+)\]\s?/;

export function parseLine(raw: string): { level: LogLine['level']; text: string } {
  const m = PREFIX.exec(raw);
  const level = m?.[1] === 'ERROR' ? 'error' : m?.[1]?.startsWith('WARN') ? 'warn' : 'info';
  return { level, text: m ? raw.slice(m[0].length) : raw };
}

/** "pvp = true, spawnradius = 10" → its pairs; null: another kind of line. */
export function parseRules(text: string): [string, string][] | null {
  if (!/^\w+ ?[=:] ?[\w-]+(, ?\w+ ?[=:] ?[\w-]+)*,?$/.test(text)) return null;
  return [...text.matchAll(/(\w+) ?[=:] ?([\w-]+)/g)].map((m) => [m[1]!.toLowerCase(), m[2]!]);
}

/** What a line of the log means for the app. Names can contain spaces, never commas. */
export function logEvent(text: string): LogEvent | null {
  if (/^Server started\.\s*$/.test(text)) return { type: 'started' };
  const m = /^Player (connected|disconnected): ([^,]+), xuid: (\d*)/.exec(text);
  if (m) return { type: m[1] as 'connected' | 'disconnected', name: m[2]!, xuid: m[3]! };
  return null;
}
