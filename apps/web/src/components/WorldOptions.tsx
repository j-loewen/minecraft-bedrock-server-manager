import { useState, type FormEvent } from 'react';
import { Button, Group, Loader, NumberInput, SimpleGrid, Stack, Switch, Text } from '@mantine/core';
import { useTranslation } from 'react-i18next';
import type { ServerStatus, WorldOptionsDto, WorldOptionsInput } from '@bedrock/shared';
import { errorMessage } from '../api';
import { useSaveWorldOptions, useWorldOptions } from '../data';
import { notifyOk } from '../lib/notify';
import { Rules } from './QuickActions';
import { ask, restartNote } from './RestartNotice';

interface Props {
  world: string;
  server: ServerStatus | undefined;
  onDone: () => void;
}

/** What level.dat holds about a world. */
export function WorldOptions(props: Props) {
  const options = useWorldOptions(props.world);
  if (options.isError) return <Text c="red">{errorMessage(options.error)}</Text>;
  if (!options.data) return <Loader />;
  return <Form {...props} options={options.data} />;
}

function Form({ world, server, onDone, options }: Props & { options: WorldOptionsDto }) {
  const { t, i18n } = useTranslation();
  const save = useSaveWorldOptions();
  const [experiments, setExperiments] = useState<Record<string, boolean>>({});
  const [rules, setRules] = useState<Record<string, boolean | number>>({});
  const [hardcore, setHardcore] = useState(options.hardcore);
  const [spawn, setSpawn] = useState<Record<'x' | 'y' | 'z', string | number>>({ x: options.spawn.x, y: options.spawn.y ?? '', z: options.spawn.z });

  // Only what is different is sent: the rest may have changed in the file.
  const changes: WorldOptionsInput = {};
  const switched = options.experiments.filter((e) => (experiments[e.id] ?? e.on) !== e.on);
  if (switched.length) changes.experiments = Object.fromEntries(switched.map((e) => [e.id, !e.on]));
  const changedRules = Object.entries(rules).filter(([rule, value]) => options.rules?.[rule] !== value);
  if (changedRules.length) changes.rules = Object.fromEntries(changedRules);
  if (hardcore !== options.hardcore) changes.hardcore = hardcore;
  const point = { x: Number(spawn.x), y: spawn.y === '' ? null : Number(spawn.y), z: Number(spawn.z) };
  if (point.x !== options.spawn.x || point.y !== options.spawn.y || point.z !== options.spawn.z) changes.spawn = point;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!ask(t('options.confirm', { name: world }), options.inUse ? restartNote(server) : '')) return;
    save.mutate({ world, ...changes }, { onSuccess: () => { notifyOk(t('options.saved', { name: world })); onDone(); } });
  };
  const shownRules = options.rules && Object.fromEntries(Object.entries({ ...options.rules, ...rules }).map(([rule, value]) => [rule, String(value)]));

  return (
    <form onSubmit={submit}>
      <Stack>
        <Text size="sm" c="dimmed">
          {[options.seed && `${t('options.seed')}: ${options.seed}`, options.version && t('options.version', { version: options.version })].filter(Boolean).join(' · ')}
        </Text>
        <div>
          <Text fw={600}>{t('options.experiments')}</Text>
          <Text size="xs" c="dimmed" mb="xs">{t('options.experimentsHint')}</Text>
          <SimpleGrid cols={{ base: 1, xs: 2 }} spacing="sm">
            {options.experiments.map(({ id, on }) => {
              // A world can have experiments this app does not know: shown with their own names.
              const known = i18n.exists(`options.names.${id}`);
              return (
                <Switch
                  key={id}
                  size="sm"
                  label={known ? t(`options.names.${id}` as 'options.names.gametest') : id}
                  description={known ? t(`options.hints.${id}` as 'options.hints.gametest') : undefined}
                  checked={experiments[id] ?? on}
                  onChange={(e) => setExperiments({ ...experiments, [id]: e.currentTarget.checked })}
                />
              );
            })}
          </SimpleGrid>
        </div>
        <div>
          <Text fw={600}>{t('options.spawn')}</Text>
          <Text size="xs" c="dimmed" mb="xs">{t('options.spawnHint')}</Text>
          <Group gap="xs" grow>
            {(['x', 'y', 'z'] as const).map((axis) => (
              <NumberInput
                key={axis}
                label={axis.toUpperCase()}
                required={axis !== 'y'}
                withAsterisk={false}
                allowDecimal={false}
                hideControls
                min={axis === 'y' ? -64 : -30_000_000}
                max={axis === 'y' ? 320 : 30_000_000}
                value={spawn[axis]}
                onChange={(value) => setSpawn({ ...spawn, [axis]: value })}
              />
            ))}
          </Group>
        </div>
        <Switch label={t('options.hardcore')} description={t('options.hardcoreHint')} checked={hardcore} onChange={(e) => setHardcore(e.currentTarget.checked)} />
        <div>
          <Text fw={600} mb="xs">{t('options.rules')}</Text>
          {shownRules ? (
            <Rules rules={shownRules} busy={false} onChange={(rule, value) => setRules({ ...rules, [rule]: value === 'true' ? true : value === 'false' ? false : Number(value) })} />
          ) : (
            <Text size="sm" c="dimmed">{t('options.rulesInUse')}</Text>
          )}
        </div>
        <Group justify="space-between">
          <Text size="xs" c="dimmed">{t('options.backup')}</Text>
          <Group gap="xs">
            <Button variant="default" onClick={onDone}>{t('common.cancel')}</Button>
            <Button type="submit" disabled={Object.keys(changes).length === 0} loading={save.isPending}>{t('common.save')}</Button>
          </Group>
        </Group>
      </Stack>
    </form>
  );
}
