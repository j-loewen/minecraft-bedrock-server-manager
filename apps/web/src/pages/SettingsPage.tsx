import { useMemo, useState } from 'react';
import { Link, Navigate, useBlocker } from '@tanstack/react-router';
import { ActionIcon, Alert, Badge, Button, Card, Code, Group, Loader, SegmentedControl, Select, Spoiler, Stack, Switch, Tabs, Text, Textarea, TextInput, Title, Tooltip } from '@mantine/core';
import { IconRestore, IconSearch } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { SETTING_GROUPS, settingValueOk, type SettingDto, type SettingGroup, type SettingsDto } from '@bedrock/shared';
import { useCan } from '../auth';
import { RestartNotice } from '../components/RestartNotice';
import { SaveBar } from '../components/SaveBar';
import { useSaveSettings, useSaveSettingsFile, useServer, useSettings } from '../data';
import { notifyOk } from '../lib/notify';

/** Those of the group "world" are on the pages of the worlds. */
type FormGroup = Exclude<SettingGroup, 'world'>;
const FORM_GROUPS = SETTING_GROUPS.filter((g): g is FormGroup => g !== 'world');

export function SettingsPage() {
  const { t } = useTranslation();
  const can = useCan();
  const { data: server } = useServer();
  const { data } = useSettings();
  const [view, setView] = useState('form');
  const [dirty, setDirty] = useState(false);
  useBlocker({ shouldBlockFn: () => dirty && !window.confirm(t('settings.leave')), enableBeforeUnload: () => dirty });

  if (!can('settings') || server?.state === 'not_installed') return <Navigate to="/" />;
  if (!data) return <Loader />;
  const change = (next: string) => {
    if (dirty && !window.confirm(t('settings.leave'))) return;
    setDirty(false);
    setView(next);
  };
  return (
    <Stack maw={900}>
      <Group justify="space-between">
        <Title order={2}>{t('nav.settings')}</Title>
        <SegmentedControl value={view} onChange={change} data={[{ value: 'form', label: t('settings.form') }, { value: 'file', label: t('settings.file') }]} />
      </Group>
      <RestartNotice />
      {view === 'form' ? <SettingsForm data={data} onDirty={setDirty} /> : <SettingsFile data={data} onDirty={setDirty} />}
    </Stack>
  );
}

function SettingsForm({ data, onDirty }: { data: SettingsDto; onDirty: (dirty: boolean) => void }) {
  const { t, i18n } = useTranslation();
  const can = useCan();
  const save = useSaveSettings();
  const [search, setSearch] = useState('');
  const [tab, setTab] = useState<FormGroup>('general');
  /** Edited settings; null: back to the default. */
  const [changes, setChangesState] = useState<Record<string, string | null>>({});
  const setChanges = (next: Record<string, string | null>) => {
    setChangesState(next);
    onDirty(Object.keys(next).length > 0);
  };
  const edit = (s: SettingDto, value: string | null) => {
    const { [s.key]: _, ...others } = changes;
    const same = value === null ? !s.isSet : value === s.value;
    setChanges(same ? others : { ...others, [s.key]: value });
  };
  const nameOf = (key: string) => {
    const name = `settings.names.${key}`;
    if (i18n.exists(name)) return t(`settings.names.${key}` as 'settings.names.gamemode');
    // Most names say what they mean: "script-watchdog-enable" → "Script watchdog enable".
    return key.charAt(0).toUpperCase() + key.slice(1).replaceAll('-', ' ');
  };

  const wanted = search.trim().toLowerCase();
  const shown = data.settings.filter((s) => s.group !== 'world' && (!wanted || `${s.key} ${nameOf(s.key)} ${s.description}`.toLowerCase().includes(wanted)));
  const ofWorlds = wanted ? data.settings.filter((s) => s.group === 'world' && `${s.key} ${nameOf(s.key)}`.toLowerCase().includes(wanted)) : [];
  const count = Object.keys(changes).length;
  const isInvalid = (key: string) => {
    const value = changes[key];
    return value != null && !settingValueOk(key, value.trim());
  };
  const invalid = Object.keys(changes).some(isInvalid);
  const groups = FORM_GROUPS.filter((g) => data.settings.some((s) => s.group === g));
  const active = groups.includes(tab) ? tab : groups[0];
  const submit = () => {
    const trimmed = Object.fromEntries(Object.entries(changes).map(([k, v]) => [k, v?.trim() ?? null]));
    save.mutate({ changes: trimmed }, { onSuccess: () => { setChanges({}); notifyOk(t('settings.saved')); } });
  };

  const fields = (group: SettingGroup) => (
    <Stack gap="lg">
      {shown.filter((s) => s.group === group).map((s) => <Field key={s.key} setting={s} name={nameOf(s.key)} change={changes[s.key]} onEdit={(value) => edit(s, value)} />)}
    </Stack>
  );
  /** Changes in tabs that are not open would go unnoticed, above all those that keep the form from being saved. */
  const changedBadge = (group: SettingGroup) => {
    const keys = data.settings.filter((s) => s.group === group && changes[s.key] !== undefined).map((s) => s.key);
    if (!keys.length) return undefined;
    return <Badge size="sm" circle color={keys.some(isInvalid) ? 'red' : 'orange'} aria-label={t('settings.unsaved', { count: keys.length })}>{keys.length}</Badge>;
  };

  return (
    // A search looks through all groups, so no tab is selected meanwhile; choosing one ends it.
    <Tabs value={wanted ? null : (active ?? null)} onChange={(g) => { setTab(g as FormGroup); setSearch(''); }}>
      <Stack>
        <TextInput aria-label={t('settings.search')} placeholder={t('settings.search')} leftSection={<IconSearch size={16} />} value={search} onChange={(e) => setSearch(e.currentTarget.value)} />
        <Tabs.List>
          {groups.map((g) => <Tabs.Tab key={g} value={g} rightSection={changedBadge(g)}>{t(`settings.groups.${g}`)}</Tabs.Tab>)}
        </Tabs.List>
        {ofWorlds.length > 0 && (
          <Alert variant="light" title={t('settings.ofWorlds', { names: ofWorlds.map((s) => nameOf(s.key)).join(', ') })}>
            <Text size="sm">{can('worlds') ? t('settings.ofWorldsHint') : t('settings.ofWorldsFile')}</Text>
            {can('worlds') && <Button component={Link} to="/worlds" size="xs" mt="xs" variant="light">{t('nav.worlds')}</Button>}
          </Alert>
        )}
        {shown.length === 0 && !ofWorlds.length && <Text c="dimmed">{t('settings.nothing')}</Text>}
        {wanted ? (
          groups.filter((g) => shown.some((s) => s.group === g)).map((g) => (
            <Card key={g} withBorder>
              <Title order={3} size="h4" mb="md">{t(`settings.groups.${g}`)}</Title>
              {fields(g)}
            </Card>
          ))
        ) : (
          active && <Tabs.Panel value={active}><Card withBorder>{fields(active)}</Card></Tabs.Panel>
        )}
        {count > 0 && (
          <SaveBar>
            <Text size="sm">{t('settings.unsaved', { count })}</Text>
            <Group gap="xs">
              <Button variant="default" onClick={() => setChanges({})}>{t('settings.discard')}</Button>
              <Button onClick={submit} disabled={invalid} loading={save.isPending}>{t('common.save')}</Button>
            </Group>
          </SaveBar>
        )}
      </Stack>
    </Tabs>
  );
}

function Field({ setting: s, name, change, onEdit }: { setting: SettingDto; name: string; change: string | null | undefined; onEdit: (value: string | null) => void }) {
  const { t } = useTranslation();
  const value = change === undefined ? s.value : (change ?? s.default ?? '');
  const isSet = change === undefined ? s.isSet : change !== null;
  const { type } = s;
  const error = change != null && !settingValueOk(s.key, change.trim()) && t('settings.invalid');
  // The control shows what is possible, so Mojang's list of values is only needed for free text.
  const description = useMemo(
    () => s.description.split('\n').filter((line) => type.kind === 'text' || !/^\s*(Allowed values|Default):/.test(line)).join('\n').trim(),
    [s.description, type.kind],
  );
  const range = () => {
    if (type.kind !== 'number' && type.kind !== 'numberOr') return undefined;
    const { min, max } = type;
    const text = min === undefined ? undefined : max === undefined || max === 2147483647 ? t('settings.from', { min }) : t('settings.range', { min, max });
    return type.kind === 'numberOr' ? t('settings.orWord', { range: text, word: type.word }) : text;
  };
  const changed = change !== undefined;
  const label = { 'aria-label': name };

  return (
    <Group align="flex-start" justify="space-between" gap="md">
      <div style={{ flex: '1 1 300px', minWidth: 0 }}>
        <Group gap={6}>
          <Text size="sm" fw={600} c={changed ? 'orange' : undefined}>{name}</Text>
          <Code>{s.key}</Code>
        </Group>
        {description && (
          <Spoiler maxHeight={38} showLabel={t('settings.more')} hideLabel={t('settings.less')} styles={{ control: { fontSize: 'var(--mantine-font-size-xs)' } }}>
            <Text size="xs" c="dimmed" style={{ whiteSpace: 'pre-line' }}>{description}</Text>
          </Spoiler>
        )}
      </div>
      <Group gap={4} wrap="nowrap" align="flex-start" style={{ flex: '0 0 260px' }}>
        <div style={{ flex: 1 }}>
          {type.kind === 'boolean' ? (
            <Switch {...label} mt={6} checked={value === 'true'} label={value === 'true' ? t('settings.on') : t('settings.off')} onChange={(e) => onEdit(String(e.currentTarget.checked))} />
          ) : type.kind === 'choice' ? (
            <Select {...label} data={type.options.includes(value) ? type.options : [value, ...type.options]} value={value} allowDeselect={false} onChange={(v) => v !== null && onEdit(v)} />
          ) : (
            <TextInput {...label} value={value} error={error} description={range()} inputWrapperOrder={['input', 'description', 'error']} inputMode={type.kind === 'number' && type.integer ? 'numeric' : undefined} onChange={(e) => onEdit(e.currentTarget.value)} />
          )}
        </div>
        <Tooltip label={t('settings.reset', { value: s.default || t('settings.empty') })}>
          <ActionIcon
            variant="subtle"
            color="gray"
            mt={4}
            aria-label={t('settings.reset', { value: s.default || t('settings.empty') })}
            style={{ visibility: s.default !== null && isSet && value !== s.default ? undefined : 'hidden' }}
            onClick={() => onEdit(s.isSet ? s.default : null)}
          >
            <IconRestore size={16} />
          </ActionIcon>
        </Tooltip>
      </Group>
    </Group>
  );
}

function SettingsFile({ data, onDirty }: { data: SettingsDto; onDirty: (dirty: boolean) => void }) {
  const { t } = useTranslation();
  const save = useSaveSettingsFile();
  /** The edited text and the one it started from: the server refuses it if the file changed since. */
  const [draft, setDraftState] = useState<{ base: string; text: string } | null>(null);
  const setDraft = (next: typeof draft) => {
    setDraftState(next);
    onDirty(next !== null);
  };
  const text = draft?.text ?? data.text;
  return (
    <>
      <Text size="sm" c="dimmed">{t('settings.fileHint')}</Text>
      <Textarea
        aria-label="server.properties"
        value={text}
        onChange={(e) => {
          const next = e.currentTarget.value;
          const base = draft?.base ?? data.text;
          setDraft(next === base ? null : { base, text: next });
        }}
        rows={28}
        spellCheck={false}
        styles={{ input: { fontFamily: 'var(--mantine-font-family-monospace)', fontSize: 12.5 } }}
      />
      {draft && (
        <SaveBar>
          <Button variant="default" onClick={() => setDraft(null)}>{t('settings.discard')}</Button>
          <Button loading={save.isPending} onClick={() => save.mutate(draft, { onSuccess: () => { setDraft(null); notifyOk(t('settings.saved')); } })}>{t('common.save')}</Button>
        </SaveBar>
      )}
    </>
  );
}
