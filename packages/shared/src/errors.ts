import { z } from 'zod';

/**
 * Stable codes of the errors users can get to see. The web app translates them (`errors.<code>` in
 * its locale files, where every code needs a text); the English message that comes with a code is
 * for API users and the fallback.
 */
export const ERROR_CODES = [
  // General
  'bad_request', 'unauthorized', 'forbidden', 'not_found', 'conflict', 'internal', 'rate_limited', 'too_large',
  // Validation rules
  'required', 'too_short', 'too_long', 'username_format', 'single_line', 'server_name_format',
  // Accounts
  'admin_only', 'permission_missing', 'wrong_login', 'wrong_current_password', 'username_taken',
  'registration_disabled', 'last_admin', 'delete_self', 'user_not_found',
  // Minecraft server
  'eula_required', 'not_installed', 'already_installed', 'already_running', 'not_running', 'busy', 'version_lookup_failed',
  'download_failed', 'archive_invalid', 'start_failed', 'crashed',
  // Settings and players
  'setting_invalid', 'settings_changed', 'file_damaged', 'gamertag_format', 'kick_reason_format', 'player_offline',
  'already_allowlisted',
  // Worlds and backups
  'world_name_format', 'world_exists', 'world_not_found', 'world_active', 'world_invalid', 'world_java', 'world_start_failed',
  'world_busy', 'backup_not_found', 'backup_failed', 'disk_full',
  // Add-ons and updates
  'addon_invalid', 'addon_unsupported', 'link_format', 'pack_not_found', 'pack_start_failed', 'variables_format', 'picture_invalid', 'picture_not_found', 'pictures_full',
  'plan_invalid', 'plan_empty', 'plan_too_large', 'plan_not_found', 'plans_full', 'textures_failed', 'version_format', 'update_start_failed',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

/** Values in an error's text. `count` picks the plural form; `reasonCode` is the error code of `reason`. */
export type ErrorParams = Record<string, string | number>;

/** What the web app needs to show an error in the user's language. */
export const errorInfoSchema = z.object({
  code: z.enum(ERROR_CODES),
  params: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
});
export type ErrorInfo = z.infer<typeof errorInfoSchema>;

/** Body of every error response. */
export interface ApiError {
  /** An ErrorCode (or another code, for errors users do not normally get to see). */
  error: string;
  /** In English. */
  message: string;
  params?: ErrorParams;
  details?: unknown;
}

/** Options of a custom zod rule (`refine`, `addIssue`) whose message can be translated. */
export const rule = (message: string, code: ErrorCode, values?: ErrorParams) => ({ message, params: { error: code, values } });

/** The error of a failed zod rule; undefined for rules without a text of their own (wrong types etc.). */
export function issueError(issue: z.core.$ZodIssue | undefined): ErrorInfo | undefined {
  if (issue?.code === 'custom' && issue.params?.error) {
    return { code: issue.params.error as ErrorCode, params: issue.params.values as ErrorParams | undefined };
  }
  if (issue?.code === 'too_small' && issue.origin === 'string') {
    const count = Number(issue.minimum);
    return count === 1 ? { code: 'required' } : { code: 'too_short', params: { count } };
  }
  if (issue?.code === 'too_big' && issue.origin === 'string') return { code: 'too_long', params: { count: Number(issue.maximum) } };
  return undefined;
}
