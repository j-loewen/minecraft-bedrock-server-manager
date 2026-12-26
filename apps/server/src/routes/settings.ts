import type { FastifyInstance, FastifyRequest } from 'fastify';
import { KNOWN_SETTINGS, replaceSettingsSchema, settingValueOk, updateSettingsSchema, type SettingDto, type SettingsDto } from '@bedrock/shared';
import { describeProperties, parseProperties } from '../bedrock/properties';
import type { BedrockService } from '../bedrock/service';
import { badRequest, conflict, parse } from '../lib/errors';
import { publishChange } from '../live/hub';
import { requirePermission } from '../plugins/auth';
import { logActivity } from '../services/activity';

/** Settings with values the server could not use, or that lead out of its folder. */
function assertValid(values: Iterable<[string, string]>) {
  for (const [key, value] of values) {
    if (!settingValueOk(key, value)) throw badRequest(`"${value}" is not a valid value for ${key}`, 'setting_invalid', { params: { key } });
  }
}

const sameText = (a: string, b: string) => a.replace(/\r\n/g, '\n') === b.replace(/\r\n/g, '\n');

/** server.properties, as a list of settings and as a file. */
export async function settingsRoutes(app: FastifyInstance, { bedrock }: { bedrock: BedrockService }) {
  const read = (): SettingsDto => {
    bedrock.assertInstalled();
    const text = bedrock.propertiesText();
    const values = parseProperties(text);
    const shipped = describeProperties(bedrock.shippedProperties());
    const setting = (key: string, fallback: string | null, description: string): SettingDto => ({
      key,
      group: KNOWN_SETTINGS.get(key)?.group ?? 'other',
      type: KNOWN_SETTINGS.get(key)?.type ?? { kind: 'text' },
      value: values.get(key) ?? fallback ?? '',
      isSet: values.has(key),
      default: fallback,
      description,
    });
    const known = new Set(shipped.map((s) => s.key));
    return {
      settings: [
        ...shipped.map((s) => setting(s.key, s.default, s.description)),
        // Written by hand, or left from an older version.
        ...[...values.keys()].filter((key) => !known.has(key)).map((key) => setting(key, null, '')),
      ],
      text,
    };
  };

  /** Pages that show a setting, also in the tab that made the change: allowlist and default level, active world. */
  const alsoChanged = () => {
    for (const area of ['players', 'worlds'] as const) app.live.publish({ kind: 'changed', area });
  };

  /** Notes which settings are different now. */
  const record = (req: FastifyRequest, before: Map<string, string>) => {
    const now = bedrock.properties();
    const changes = [...new Set([...before.keys(), ...now.keys()])].filter((key) => before.get(key) !== now.get(key)).map((key) => `${key}=${now.get(key) ?? ''}`);
    if (changes.length) logActivity(req, 'settings_changed', { changes: changes.join(', ').slice(0, 1000) });
  };

  app.get('/api/settings', async (req) => {
    requirePermission(req, 'settings');
    return read();
  });

  app.patch('/api/settings', async (req) => {
    requirePermission(req, 'settings');
    bedrock.assertInstalled();
    const { changes } = parse(updateSettingsSchema, req.body);
    assertValid(Object.entries(changes).filter((c): c is [string, string] => c[1] !== null));
    const before = bedrock.properties();
    bedrock.changeProperties(changes);
    record(req, before);
    publishChange(req, 'settings');
    alsoChanged();
    return read();
  });

  app.put('/api/settings/file', async (req) => {
    requirePermission(req, 'settings');
    bedrock.assertInstalled();
    const { text, base } = parse(replaceSettingsSchema, req.body);
    if (!sameText(base, bedrock.propertiesText())) throw conflict('The settings were changed meanwhile', 'settings_changed');
    assertValid(parseProperties(text));
    const before = bedrock.properties();
    bedrock.writeProperties(text.replace(/\r\n/g, '\n'));
    record(req, before);
    publishChange(req, 'settings');
    alsoChanged();
    return read();
  });
}
