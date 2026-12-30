import { z } from 'zod';

export const SETTING_GROUPS = ['general', 'world', 'players', 'network', 'performance', 'anticheat', 'logging', 'scripting', 'other'] as const;
export type SettingGroup = (typeof SETTING_GROUPS)[number];

export type SettingType =
  | { kind: 'text' }
  | { kind: 'boolean' }
  | { kind: 'choice'; options: string[] }
  | { kind: 'number'; min?: number; max?: number; integer: boolean }
  /** A number, or one word that stands for something else ("unlimited", "Disabled"). */
  | { kind: 'numberOr'; word: string; min: number; max: number; integer: boolean };

interface KnownSetting {
  group: SettingGroup;
  type: SettingType;
}

const text: SettingType = { kind: 'text' };
const bool: SettingType = { kind: 'boolean' };
const choice = (...options: string[]): SettingType => ({ kind: 'choice', options });
const int = (min?: number, max?: number): SettingType => ({ kind: 'number', min, max, integer: true });
const float = (min?: number, max?: number): SettingType => ({ kind: 'number', min, max, integer: false });
const limit: SettingType = { kind: 'numberOr', word: 'unlimited', min: 1, max: 2147483647, integer: true };

const group = (name: SettingGroup, settings: Record<string, SettingType>): [string, KnownSetting][] =>
  Object.entries(settings).map(([key, type]) => [key, { group: name, type }]);

/**
 * How to show and check the settings of server.properties we know. Explanations and defaults come
 * from the file Mojang ships, so settings missing here still show up, as plain text.
 */
export const KNOWN_SETTINGS: ReadonlyMap<string, KnownSetting> = new Map([
  ...group('general', {
    'server-name': text,
    'max-players': int(1),
    'allow-list': bool,
    'enable-lan-visibility': bool,
    'online-mode': bool,
    'texturepack-required': bool,
  }),
  // Only in the file: the pages of the worlds are for these.
  ...group('world', {
    'level-name': text,
    'level-seed': text,
    difficulty: choice('peaceful', 'easy', 'normal', 'hard'),
    'allow-cheats': bool,
  }),
  ...group('players', {
    gamemode: choice('survival', 'creative', 'adventure'),
    'force-gamemode': bool,
    'default-player-permission-level': choice('visitor', 'member', 'operator'),
    'player-idle-timeout': int(0),
    'allow-player-joining': bool,
    'chat-restriction': choice('None', 'Dropped', 'Disabled'),
    'disable-player-interaction': bool,
    'disable-custom-skins': bool,
    'disable-persona': bool,
    'disable-client-vibrant-visuals': bool,
  }),
  ...group('network', {
    'server-port': int(1, 65535),
    'server-udp-ports': text,
    'server-ip': text,
    'server-public-ip': text,
    'compression-threshold': int(0, 65535),
    'compression-algorithm': choice('zlib', 'snappy'),
  }),
  ...group('performance', {
    'view-distance': int(5),
    'tick-distance': int(4, 12),
    'max-threads': int(0),
    'client-side-chunk-generation-enabled': bool,
    'server-build-radius-ratio': { kind: 'numberOr', word: 'Disabled', min: 0, max: 1, integer: false },
    'block-network-ids-are-hashes': bool,
    'server-performance-warning-threshold-ms': int(),
    'server-performance-warning-cooldown-minutes': int(0),
    'persistent-ticking-area-max-count': limit,
    'persistent-ticking-area-max-chunks': limit,
    'transient-ticking-area-max-chunks': limit,
  }),
  ...group('anticheat', {
    'server-authoritative-movement-strict': bool,
    'server-authoritative-dismount-strict': bool,
    'server-authoritative-entity-interactions-strict': bool,
    'server-authoritative-entity-attack-request-validation': choice('disabled', 'observe', 'enforce'),
    'server-authoritative-entity-attack-range-validation': choice('disabled', 'observe', 'enforce'),
    'server-authoritative-entity-attack-range-tolerance': float(0),
    'player-position-acceptance-threshold': float(0),
    'player-movement-action-direction-threshold': float(0, 1),
    'server-authoritative-block-breaking-pick-range-scalar': float(0),
  }),
  ...group('logging', {
    'content-log-file-enabled': bool,
    'content-log-console-output-enabled': bool,
    'content-log-level': choice('error', 'warning', 'info', 'verbose'),
    'diagnostics-capture-auto-start': bool,
    'diagnostics-capture-max-files': int(0),
    'diagnostics-capture-max-file-size': int(1),
    'sentry-rate-limit-window': int(0),
    'sentry-max-events-per-window': int(0),
    'enable-profiler': bool,
    'enable-editor-network-metrics': bool,
  }),
  ...group('scripting', {
    'allow-outbound-script-debugging': bool,
    'allow-inbound-script-debugging': bool,
    'force-inbound-debug-port': int(1, 65535),
    'script-debugger-listen-address': text,
    'script-debugger-auto-attach': choice('disabled', 'connect', 'listen'),
    'script-debugger-auto-attach-connect-address': text,
    'script-debugger-auto-attach-timeout': int(0),
    'script-debugger-passcode': text,
    'script-watchdog-enable': bool,
    'script-watchdog-enable-exception-handling': bool,
    'script-watchdog-enable-shutdown': bool,
    'script-watchdog-hang-exception': bool,
    'script-watchdog-hang-threshold': int(0),
    'script-watchdog-spike-threshold': int(0),
    'script-watchdog-slow-threshold': int(0),
    'script-watchdog-memory-warning': int(0, 2000),
    'script-watchdog-memory-limit': int(0, 2000),
    'convert-world-to-editor-project': bool,
  }),
]);

const numberOk = (value: string, { min, max, integer }: { min?: number; max?: number; integer: boolean }) => {
  if (!(integer ? /^-?\d{1,15}$/ : /^-?\d{1,15}(\.\d{1,15})?$/).test(value)) return false;
  const n = Number(value);
  return (min === undefined || n >= min) && (max === undefined || n <= max);
};

/** Can this setting have this value? Used by the form and by the server. */
export function settingValueOk(key: string, value: string): boolean {
  // One line, and nothing that is cut off when the file is read.
  // eslint-disable-next-line no-control-regex
  if (value.length > 1000 || /[\u0000-\u001f\u007f\u2028\u2029]/.test(value) || value !== value.trim()) return false;
  if (key === 'server-name') return value !== '' && !value.includes(';');
  // The name of the world's folder: it must not lead anywhere else.
  if (key === 'level-name') return value !== '' && value.length <= 100 && !/[;/`?*\\<>|":]/.test(value) && !/^\.+$/.test(value);
  const type = KNOWN_SETTINGS.get(key)?.type ?? text;
  switch (type.kind) {
    case 'text':
      return true;
    case 'boolean':
      return value === 'true' || value === 'false';
    case 'choice':
      return type.options.includes(value);
    case 'number':
      return numberOk(value, type);
    case 'numberOr':
      return value.toLowerCase() === type.word.toLowerCase() || numberOk(value, type);
  }
}

export interface SettingDto {
  key: string;
  group: SettingGroup;
  type: SettingType;
  /** What the file says, else the default. */
  value: string;
  /** The file has a line for it. */
  isSet: boolean;
  /** As shipped by Mojang; null when this version does not know the setting. */
  default: string | null;
  /** Mojang's explanation (English). */
  description: string;
}

export interface SettingsDto {
  settings: SettingDto[];
  /** The whole file. */
  text: string;
}

export const updateSettingsSchema = z.object({
  /** New values by key; null: back to the default. */
  changes: z.record(z.string().regex(/^[a-z0-9][a-z0-9.-]{0,99}$/i), z.string().nullable()),
});
export type UpdateSettingsInput = z.infer<typeof updateSettingsSchema>;

export const replaceSettingsSchema = z.object({
  text: z.string().max(256 * 1024),
  /** The text the edit started from: refused when the file changed meanwhile. */
  base: z.string().max(256 * 1024),
});
export type ReplaceSettingsInput = z.infer<typeof replaceSettingsSchema>;
