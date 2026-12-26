import { useState } from 'react';
import { Button, Card, Chip, Group, Radio, Stack, Switch, Text, TextInput, Title } from '@mantine/core';
import { useTranslation } from 'react-i18next';
import type { RestartSchedule } from '@bedrock/shared';
import { useCan } from '../auth';
import { useSaveSchedule, useSchedule } from '../data';
import i18n from '../i18n';
import { dateTime } from '../lib/format';
import { notifyOk } from '../lib/notify';

/** Monday first; 0 is Sunday. The 7th of January 2024 was one. */
const DAYS = [1, 2, 3, 4, 5, 6, 0];
const dayName = (day: number) => new Date(2024, 0, 7 + day).toLocaleDateString(i18n.language, { weekday: 'short' });

export function RestartScheduleCard() {
  const { t } = useTranslation();
  const can = useCan();
  const { data } = useSchedule();
  const save = useSaveSchedule();
  const [draft, setDraft] = useState<RestartSchedule | null>(null);
  if (!can('power') || !data) return null;
  const { next, timeZone, clock, ...saved } = data;
  const value = draft ?? saved;
  const edit = (change: Partial<RestartSchedule>) => setDraft({ ...value, ...change });
  const send = (input: RestartSchedule) => save.mutate(input, { onSuccess: () => { setDraft(null); notifyOk(t('schedule.saved')); } });
  return (
    <Card withBorder>
      <Group justify="space-between">
        <Title order={3} size="h4">{t('schedule.title')}</Title>
        <Group gap="sm">
          <Text size="sm" c="dimmed">{next ? t('schedule.next', { date: dateTime(next) }) : t('schedule.off')}</Text>
          {/* Off counts at once; what to do when is chosen and saved below. */}
          <Switch checked={value.enabled} disabled={save.isPending} aria-label={t('schedule.title')} onChange={(e) => (e.currentTarget.checked ? edit({ enabled: true }) : saved.enabled ? send({ ...saved, enabled: false }) : setDraft(null))} />
        </Group>
      </Group>
      {value.enabled && (
        <Stack mt="md">
          <TextInput type="time" required label={t('schedule.time')} description={timeZone ? t('schedule.clockZone', { clock, zone: timeZone }) : t('schedule.clock', { clock })} maw={260} value={value.time} onChange={(e) => edit({ time: e.currentTarget.value })} />
          <div>
            <Text size="sm" fw={500} mb={4}>{t('schedule.days')}</Text>
            <Chip.Group multiple value={value.days.map(String)} onChange={(days) => edit({ days: days.map(Number) })}>
              <Group gap={6}>{DAYS.map((d) => <Chip key={d} value={String(d)} size="sm">{dayName(d)}</Chip>)}</Group>
            </Chip.Group>
            {value.days.length === 0 && <Text size="xs" c="red" mt={4}>{t('schedule.needsDay')}</Text>}
          </div>
          <Radio.Group label={t('schedule.whenPlaying')} value={value.whenPlaying} onChange={(v) => edit({ whenPlaying: v as RestartSchedule['whenPlaying'] })}>
            <Stack gap="xs" mt="xs">
              <Radio value="warn" label={t('schedule.warn')} />
              <Radio value="skip" label={t('schedule.skip')} />
            </Stack>
          </Radio.Group>
          <Text size="xs" c="dimmed">{t('schedule.hint')}</Text>
          {draft && (
            <Group justify="flex-end">
              <Button variant="default" onClick={() => setDraft(null)}>{t('common.cancel')}</Button>
              <Button disabled={!value.time || value.days.length === 0} loading={save.isPending} onClick={() => send(value)}>{t('common.save')}</Button>
            </Group>
          )}
        </Stack>
      )}
    </Card>
  );
}
