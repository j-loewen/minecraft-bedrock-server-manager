import path from 'node:path';
import type { PackType } from '@bedrock/shared';
import { readList, writeList } from './access-files';

export const PACK_FOLDER: Record<PackType, string> = { behavior: 'behavior_packs', resource: 'resource_packs' };

/** As in world_behavior_packs.json; may have more fields (e.g. subpack), which are kept. */
export interface PackEntry extends Record<string, unknown> {
  pack_id: string;
  version: unknown;
}

const entryFile = (worldDir: string, type: PackType) => path.join(worldDir, `world_${PACK_FOLDER[type]}.json`);

export const samePack = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The packs a world uses. */
export const readEntries = (worldDir: string, type: PackType) => readList<PackEntry>(entryFile(worldDir, type), (e) => typeof e.pack_id === 'string');
export const writeEntries = (worldDir: string, type: PackType, entries: PackEntry[]) => writeList(entryFile(worldDir, type), entries);
