import { z } from 'zod';
import { rule, type ErrorInfo } from './errors';

export const updatePolicySchema = z.object({
  /** Install new versions by itself. */
  auto: z.boolean(),
  /** From this hour of the day (the container's time zone), when nobody is playing. */
  hour: z.number().int().min(0).max(23),
});
export type UpdateSettings = z.infer<typeof updatePolicySchema>;
export const DEFAULT_UPDATE_SETTINGS: UpdateSettings = { auto: false, hour: 4 };

export const installVersionSchema = z.object({
  /** Without: the current one. */
  version: z.string().trim().refine((v) => /^\d{1,4}(\.\d{1,4}){3}$/.test(v), rule('A version looks like 1.26.71.1', 'version_format')).optional(),
});
export type InstallVersionInput = z.infer<typeof installVersionSchema>;

export interface UpdatesDto {
  installed: string | null;
  /** The newest version; null: not known yet. */
  latest: string | null;
  available: boolean;
  checkedAt: string | null;
  settings: UpdateSettings;
  /** What is going on. */
  task: { version: string; step: 'downloading' | 'installing'; progress: number | null } | null;
  /** Why the last check or update failed. */
  error: ErrorInfo | null;
}
