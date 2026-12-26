import path from 'node:path';
import { PLAYER_LEVELS, type PlayerLevel } from '@bedrock/shared';
import { HttpError } from '../lib/errors';
import { readText, writeFileAtomic } from '../lib/files';

/** Entries may have more fields than we know: they are kept. */
export interface AllowlistEntry extends Record<string, unknown> {
  name: string;
  xuid?: string;
  ignoresPlayerLimit?: boolean;
}

export interface PermissionEntry extends Record<string, unknown> {
  xuid: string;
  permission: PlayerLevel;
}

/** Reads a list. A damaged file is an error, not an empty list: saving would wipe what is in it. */
export function readList<T>(file: string, valid: (entry: Record<string, unknown>) => boolean): T[] {
  const text = readText(file)?.trim();
  if (!text) return [];
  try {
    const list = JSON.parse(text) as unknown;
    if (!Array.isArray(list) || !list.every((e) => typeof e === 'object' && e !== null && valid(e as Record<string, unknown>))) throw new Error();
    return list as T[];
  } catch {
    const name = path.basename(file);
    throw new HttpError(409, 'file_damaged', `${name} is damaged; please correct it by hand`, { params: { file: name } });
  }
}

export const writeList = (file: string, list: unknown[]) => writeFileAtomic(file, `${JSON.stringify(list, null, 2)}\n`);

const allowlistFile = (serverDir: string) => path.join(serverDir, 'allowlist.json');
const permissionsFile = (serverDir: string) => path.join(serverDir, 'permissions.json');

export const readAllowlist = (serverDir: string) => readList<AllowlistEntry>(allowlistFile(serverDir), (e) => typeof e.name === 'string');
export const writeAllowlist = (serverDir: string, list: AllowlistEntry[]) => writeList(allowlistFile(serverDir), list);

export const readPermissions = (serverDir: string) =>
  readList<PermissionEntry>(permissionsFile(serverDir), (e) => typeof e.xuid === 'string' && PLAYER_LEVELS.includes(e.permission as PlayerLevel));
export const writePermissions = (serverDir: string, list: PermissionEntry[]) => writeList(permissionsFile(serverDir), list);

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Is this the entry of that player? By XUID if both have one: names can change. */
export const isEntryOf = (entry: AllowlistEntry, player: { name?: string | null; xuid?: string | null }) =>
  entry.xuid && player.xuid ? entry.xuid === player.xuid : Boolean(player.name) && sameName(entry.name, player.name!);
