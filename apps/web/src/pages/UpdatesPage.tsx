import { useState, type FormEvent } from 'react';
import { Navigate } from '@tanstack/react-router';
import { Alert, Button, Card, Group, Loader, Progress, Select, SimpleGrid, Stack, Switch, Text, TextInput, Title } from '@mantine/core';
import { IconAlertCircle, IconDownload, IconRefresh } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { errorMessage, translateError } from '../api';
import { useCan } from '../auth';
import { ask, restartNote } from '../components/RestartNotice';
import { useCheckUpdates, useInstallUpdate, useServer, useUpdatePolicy, useUpdates } from '../data';
import { dateTime } from '../lib/format';
import { notifyOk } from '../lib/notify';

export function UpdatesPage() {
  const { t } = useTranslation();
  const can = useCan();
  const { data: server } = useServer();
  const updates = useUpdates();
  const check = useCheckUpdates();
  const install = useInstallUpdate();
  const policy = useUpdatePolicy();
  const [version, setVersion] = useState('');
  if (!can('updates') || server?.state === 'not_installed') return <Navigate to="/" />;
  if (updates.isError) return <Alert color="red">{errorMessage(updates.error)}</Alert>;
  if (!updates.data) return <Loader />;
  const { installed, latest, available, checkedAt, settings, task, error } = updates.data;
  const percent = Math.floor((task?.progress ?? 0) * 100);
  const start = (wanted?: string) => ask(t('updates.confirm', { version: wanted ?? latest }), restartNote(server)) && install.mutate(wanted);
  const save = (next: typeof settings) => policy.mutate(next, { onSuccess: () => notifyOk(t('updates.saved')) });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    start(version.trim());
  };
  return (
    <Stack maw={760}>
      <Title order={2}>{t('nav.updates')}</Title>
      {error && !task && <Alert color="red" icon={<IconAlertCircle size={18} />} title={t('updates.failed')}>{translateError(error)}</Alert>}
      <Card withBorder>
        <SimpleGrid cols={{ base: 1, xs: 2 }}>
          <div>
            <Text size="sm" c="dimmed">{t('updates.installed')}</Text>
            <Text size="lg" fw={600}>{installed}</Text>
          </div>
          <div>
            <Text size="sm" c="dimmed">{t('updates.latest')}</Text>
            <Text size="lg" fw={600}>{latest ?? t('updates.unknown')}</Text>
            {checkedAt && <Text size="xs" c="dimmed">{t('updates.checked', { date: dateTime(checkedAt) })}</Text>}
          </div>
        </SimpleGrid>
        {task ? (
          <div style={{ marginTop: 16 }}>
            <Text size="sm" mb={4}>{task.progress === null ? t('updates.preparing', { version: task.version }) : t('updates.downloading', { version: task.version, percent })}</Text>
            <Progress value={task.progress === null ? 100 : percent} animated striped={task.progress === null} aria-label={t('nav.updates')} />
          </div>
        ) : (
          <>
            <Group mt="lg" gap="xs">
              {available && <Button leftSection={<IconDownload size={16} />} loading={install.isPending} onClick={() => start()}>{t('updates.install', { version: latest })}</Button>}
              <Button variant="default" leftSection={<IconRefresh size={16} />} loading={check.isPending} onClick={() => check.mutate(undefined)}>{t('updates.check')}</Button>
              {latest && !available && <Text size="sm">{t('updates.current')}</Text>}
            </Group>
            {available && <Text size="xs" c="dimmed" mt="xs">{t('updates.hint')}</Text>}
          </>
        )}
      </Card>
      <Card withBorder>
        <Stack>
          <Switch label={t('updates.auto')} description={t('updates.autoHint')} checked={settings.auto} disabled={policy.isPending} onChange={(e) => save({ ...settings, auto: e.currentTarget.checked })} />
          {settings.auto && (
            <Select
              label={t('updates.hour')}
              description={t('updates.hourHint')}
              maw={300}
              allowDeselect={false}
              disabled={policy.isPending}
              data={Array.from({ length: 24 }, (_, h) => ({ value: String(h), label: `${String(h).padStart(2, '0')}:00` }))}
              value={String(settings.hour)}
              onChange={(v) => v !== null && save({ ...settings, hour: Number(v) })}
            />
          )}
        </Stack>
      </Card>
      <Card withBorder component="form" onSubmit={submit}>
        <Title order={3} size="h4">{t('updates.other')}</Title>
        <Text size="sm" c="dimmed" mb="md">{t('updates.otherHint')}</Text>
        {settings.auto && <Text size="sm" c="orange" mb="md">{t('updates.otherAuto')}</Text>}
        <Group align="flex-end" gap="xs">
          <TextInput label={t('updates.version')} placeholder="1.26.71.1" required pattern="\d+(\.\d+){3}" value={version} onChange={(e) => setVersion(e.currentTarget.value)} />
          <Button type="submit" variant="default" disabled={task !== null} loading={install.isPending}>{t('updates.installOther')}</Button>
        </Group>
      </Card>
    </Stack>
  );
}
