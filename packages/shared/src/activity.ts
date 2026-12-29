/**
 * What the activity log records. Stored in the database: never rename one. The web app has a text
 * for each (`activity.actions.<action>`), filled with the entry's params.
 */
export const ACTIVITY_ACTIONS = [
  'server_installed', 'server_started', 'server_stopped', 'server_restarted', 'server_crashed',
  'schedule_changed', 'schedule_restarted', 'schedule_skipped',
  'command', 'settings_changed',
  'player_allowed', 'player_disallowed', 'player_level', 'player_kicked',
  'world_created', 'world_uploaded', 'world_replaced', 'world_switched', 'world_renamed', 'world_duplicated', 'world_deleted', 'world_downloaded', 'world_options',
  'backup_made', 'backup_failed', 'backup_restored', 'backup_deleted', 'backup_downloaded', 'backup_settings',
  'addon_installed', 'addon_deleted', 'addon_link', 'addons_changed', 'scripts_changed',
  'pictures_on', 'pictures_off', 'picture_added', 'picture_renamed', 'picture_deleted',
  'plans_on', 'plans_off', 'plan_added', 'plan_renamed', 'plan_deleted',
  'update_installed', 'update_failed', 'update_settings',
  'user_registered', 'user_created', 'user_changed', 'user_password', 'user_deleted', 'registration_opened', 'registration_closed',
] as const;
export type ActivityAction = (typeof ACTIVITY_ACTIONS)[number];
export type ActivityParams = Record<string, string | number>;

export interface ActivityDto {
  id: number;
  at: string;
  /** Username at that time; null: the app itself. */
  user: string | null;
  action: ActivityAction;
  params: ActivityParams;
}

export interface ActivityPage {
  /** Newest first. */
  entries: ActivityDto[];
  /** There are older ones: ask with `before` = the last id. */
  more: boolean;
}
