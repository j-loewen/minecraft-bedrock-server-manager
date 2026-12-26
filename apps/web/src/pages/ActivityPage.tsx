import { Navigate } from '@tanstack/react-router';
import { Alert, Button, Group, Loader, Stack, Table, Text, Title } from '@mantine/core';
import { useTranslation } from 'react-i18next';
import type { ActivityDto } from '@bedrock/shared';
import { errorMessage } from '../api';
import { useMe } from '../auth';
import { useActivity } from '../data';
import { dateTime } from '../lib/format';

export function ActivityPage() {
  const { data: me } = useMe();
  return me?.role === 'admin' ? <Entries /> : <Navigate to="/" />;
}

function Entries() {
  const { t } = useTranslation();
  const activity = useActivity();
  if (activity.isError && !activity.data) return <Alert color="red">{errorMessage(activity.error)}</Alert>;
  if (!activity.data) return <Loader />;
  const entries = activity.data.pages.flatMap((p) => p.entries);
  const what = ({ action, params }: ActivityDto) =>
    t(`activity.actions.${action}`, { ...params, ...(typeof params.made === 'string' && { made: dateTime(params.made) }) });
  return (
    <Stack maw={1000}>
      <div>
        <Title order={2}>{t('nav.activity')}</Title>
        <Text size="sm" c="dimmed">{t('activity.hint')}</Text>
      </div>
      {entries.length === 0 ? (
        <Text c="dimmed">{t('activity.none')}</Text>
      ) : (
        <Table verticalSpacing="xs">
          <Table.Thead visibleFrom="sm">
            <Table.Tr>
              <Table.Th w={190}>{t('activity.when')}</Table.Th>
              <Table.Th w={150}>{t('activity.who')}</Table.Th>
              <Table.Th>{t('activity.what')}</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {entries.map((e) => {
              const who = e.user ?? t('activity.app');
              return (
                <Table.Tr key={e.id}>
                  <Table.Td visibleFrom="sm"><Text size="sm">{dateTime(e.at)}</Text></Table.Td>
                  <Table.Td visibleFrom="sm"><Text size="sm" fw={e.user ? 500 : undefined} c={e.user ? undefined : 'dimmed'}>{who}</Text></Table.Td>
                  <Table.Td>
                    <Text size="sm" style={{ overflowWrap: 'anywhere' }}>{what(e)}</Text>
                    <Text size="xs" c="dimmed" hiddenFrom="sm">{who} · {dateTime(e.at)}</Text>
                  </Table.Td>
                </Table.Tr>
              );
            })}
          </Table.Tbody>
        </Table>
      )}
      {activity.hasNextPage && (
        <Group justify="center">
          <Button variant="default" loading={activity.isFetchingNextPage} onClick={() => void activity.fetchNextPage()}>{t('activity.more')}</Button>
        </Group>
      )}
    </Stack>
  );
}
