import { Badge } from '@mantine/core';
import { useTranslation } from 'react-i18next';
import type { ServerState } from '@bedrock/shared';
import { useServer } from '../data';

const COLOR: Record<ServerState, string> = {
  not_installed: 'gray',
  installing: 'blue',
  stopped: 'gray',
  starting: 'yellow',
  running: 'green',
  stopping: 'yellow',
  crashed: 'red',
};

export function StateBadge({ size }: { size?: string }) {
  const { t } = useTranslation();
  const { data } = useServer();
  if (!data) return null;
  return <Badge size={size} variant="light" color={COLOR[data.state]}>{t(`state.${data.state}`)}</Badge>;
}
