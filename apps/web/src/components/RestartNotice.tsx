import { Alert, Button, Group, Text } from '@mantine/core';
import { IconRefresh } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import type { ServerStatus } from '@bedrock/shared';
import { useCan } from '../auth';
import { useServer, useServerAction } from '../data';
import i18n from '../i18n';

/** Asks before players are thrown out. */
export const confirmPlayers = (server: ServerStatus) =>
  server.players.length === 0 || window.confirm(i18n.t('dashboard.confirmPlayers', { count: server.players.length }));

/** Shown while the running server does not use the saved settings yet. */
export function RestartNotice() {
  const { t } = useTranslation();
  const can = useCan();
  const { data: server } = useServer();
  const action = useServerAction();
  if (!server?.restartNeeded) return null;
  return (
    <Alert color="orange" icon={<IconRefresh size={18} />} title={t('restart.title')}>
      <Group justify="space-between">
        <Text size="sm">{t('restart.text')}</Text>
        {can('power') && (
          <Button size="xs" color="orange" variant="light" loading={action.isPending} onClick={() => confirmPlayers(server) && action.mutate('restart')}>
            {t('restart.now')}
          </Button>
        )}
      </Group>
    </Alert>
  );
}
