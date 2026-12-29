import { useState, type FormEvent } from 'react';
import { Alert, Button, Drawer, Group, Loader, NumberInput, SegmentedControl, Stack, Switch, Text, TextInput } from '@mantine/core';
import { IconSend } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { DIFFICULTIES, RULE_GROUPS } from '@bedrock/shared';
import { errorMessage } from '../api';
import { useCan } from '../auth';
import { useCommand, useQuickActions, useSaveSettings, useSettings } from '../data';
import { ask } from './RestartNotice';

const TIMES = ['day', 'noon', 'night', 'midnight'] as const;
const WEATHERS = ['clear', 'rain', 'thunder'] as const;
const RULE_GROUP_IDS = Object.keys(RULE_GROUPS) as (keyof typeof RULE_GROUPS)[];

/** Common commands as buttons, next to the log that shows what the server answers. */
export function QuickActions({ opened, onClose }: { opened: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <Drawer opened={opened} onClose={onClose} position="right" size={360} title={t('quick.title')} withOverlay={false} lockScroll={false} trapFocus={false} closeOnClickOutside={false}>
      {opened && <Actions />}
    </Drawer>
  );
}

function Actions() {
  const { t } = useTranslation();
  const can = useCan();
  const quick = useQuickActions(true);
  const command = useCommand();
  const settings = useSettings();
  const save = useSaveSettings();
  const [message, setMessage] = useState('');
  const run = (text: string) => command.mutate(text);
  const refresh = { onSuccess: () => void quick.refetch() };
  const difficulty = settings.data?.settings.find((s) => s.key === 'difficulty')?.value;
  const say = (e: FormEvent) => {
    e.preventDefault();
    command.mutate(`say ${message.trim()}`, { onSuccess: () => setMessage('') });
  };
  return (
    <Stack>
      <form onSubmit={say}>
        <Group gap="xs" align="flex-end" wrap="nowrap">
          <TextInput flex={1} label={t('quick.message')} maxLength={500} pattern=".*\S.*" required withAsterisk={false} value={message} onChange={(e) => setMessage(e.currentTarget.value)} />
          <Button type="submit" px="sm" aria-label={t('console.send')} disabled={command.isPending}><IconSend size={16} /></Button>
        </Group>
      </form>
      {quick.data?.cheats === false && (
        <Alert color="orange" p="sm">
          <Text size="sm">{t('quick.needCheats')}</Text>
          {can('settings') && (
            <Button size="xs" mt="xs" variant="light" color="orange" loading={save.isPending} onClick={() => ask(t('quick.confirmCheats')) && save.mutate({ changes: { 'allow-cheats': 'true' } }, refresh)}>
              {t('quick.turnOnCheats')}
            </Button>
          )}
        </Alert>
      )}
      <div>
        <Text size="sm" fw={500} mb={4}>{t('quick.time')}</Text>
        <Group gap={6}>{TIMES.map((time) => <Button key={time} size="xs" variant="default" disabled={command.isPending} onClick={() => run(`time set ${time}`)}>{t(`quick.times.${time}`)}</Button>)}</Group>
      </div>
      <div>
        <Text size="sm" fw={500} mb={4}>{t('quick.weather')}</Text>
        <Group gap={6}>{WEATHERS.map((w) => <Button key={w} size="xs" variant="default" disabled={command.isPending} onClick={() => run(`weather ${w}`)}>{t(`quick.weathers.${w}`)}</Button>)}</Group>
      </div>
      {can('settings') && difficulty && (
        <div>
          <Text size="sm" fw={500} mb={4}>{t('quick.difficulty')}</Text>
          {/* Saved as a setting, which a running server takes over at once. */}
          <SegmentedControl fullWidth size="xs" data={[...DIFFICULTIES]} value={difficulty} disabled={save.isPending} onChange={(value) => save.mutate({ changes: { difficulty: value } })} />
        </div>
      )}
      <div>
        <Text size="sm" fw={500}>{t('quick.rules')}</Text>
        <Text size="xs" c="dimmed" mb="xs">{t('quick.rulesHint')}</Text>
        {quick.isPending ? (
          <Loader size="sm" />
        ) : quick.isError ? (
          <Text size="sm" c="red">{errorMessage(quick.error)}</Text>
        ) : quick.data.rules === null ? (
          <Text size="sm">{t('quick.noRules')}</Text>
        ) : (
          <Rules rules={quick.data.rules} busy={command.isPending} onChange={(rule, value) => command.mutate(`gamerule ${rule} ${value}`, refresh)} />
        )}
      </div>
    </Stack>
  );
}

/** Game rules as switches and numbers, in groups. Values are text, as the server's commands have them. */
export function Rules({ rules, busy, onChange }: { rules: Record<string, string>; busy: boolean; onChange: (rule: string, value: string) => void }) {
  const { t, i18n } = useTranslation();
  const known = new Set<string>(Object.values(RULE_GROUPS).flat());
  const groups: [keyof typeof RULE_GROUPS | 'other', string[]][] = [
    ...RULE_GROUP_IDS.map((id): [typeof id, string[]] => [id, RULE_GROUPS[id].filter((rule) => Object.hasOwn(rules, rule))]),
    // Newer servers may have rules this app does not know: shown with the server's name.
    ['other', Object.keys(rules).filter((rule) => !known.has(rule)).sort()],
  ];
  return (
    <Stack gap="lg">
      {groups.filter(([, list]) => list.length > 0).map(([id, list]) => (
        <Stack key={id} gap="xs" role="group" aria-label={t(`quick.groups.${id}`)}>
          <Text size="sm" fw={600}>{t(`quick.groups.${id}`)}</Text>
          {list.map((rule) => {
            const value = rules[rule]!;
            const name = i18n.exists(`quick.names.${rule}`) ? t(`quick.names.${rule}` as 'quick.names.pvp') : rule;
            return value === 'true' || value === 'false' ? (
              <Switch key={rule} size="sm" label={name} title={rule} checked={value === 'true'} disabled={busy} onChange={(e) => onChange(rule, String(e.currentTarget.checked))} />
            ) : /^-?\d+$/.test(value) ? (
              <RuleNumber key={`${rule}=${value}`} name={name} rule={rule} value={Number(value)} busy={busy} onChange={(next) => onChange(rule, String(next))} />
            ) : (
              <Text key={rule} size="sm" title={rule}>{name}: {value}</Text>
            );
          })}
        </Stack>
      ))}
    </Stack>
  );
}

/** Sent when the field is left or with Enter, not with every digit. */
function RuleNumber({ name, rule, value, busy, onChange }: { name: string; rule: string; value: number; busy: boolean; onChange: (value: number) => void }) {
  const [draft, setDraft] = useState<string | number>(value);
  const send = () => (typeof draft === 'number' ? draft !== value && onChange(draft) : setDraft(value));
  return (
    <NumberInput size="xs" label={name} title={rule} min={0} allowDecimal={false} hideControls disabled={busy} value={draft} onChange={setDraft} onBlur={send} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
  );
}
