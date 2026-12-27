import type { ReactNode } from 'react';
import { Avatar, Badge, Group, Text } from '@mantine/core';
import { IconPuzzle } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import type { PackDto } from '@bedrock/shared';
import { packUrl } from '../data';
import { fileSize } from '../lib/format';

/** A pack's picture, name and description. Without `pack`, a world lists it but it is not there. */
export function PackInfo({ id, pack, children }: { id: string; pack: PackDto | undefined; children?: ReactNode }) {
  const { t } = useTranslation();
  return (
    <>
      <Avatar src={pack?.hasIcon && pack.world === null ? `${packUrl(id)}/icon` : null} radius="sm" alt=""><IconPuzzle size={20} /></Avatar>
      <div style={{ minWidth: 0 }}>
        <Group gap="xs">
          <Text size="sm" fw={600} style={{ overflowWrap: 'anywhere' }}>{pack?.name ?? id}</Text>
          {pack ? <Text size="xs" c="dimmed">{pack.version} · {fileSize(pack.size)}</Text> : <Badge size="sm" color="red" variant="light">{t('addons.missing')}</Badge>}
          {pack?.world && <Badge size="sm" color="gray" variant="light">{t('addons.ownPack')}</Badge>}
        </Group>
        <Text size="xs" c="dimmed" lineClamp={2}>{pack ? pack.description : t('addons.missingHint')}</Text>
        {children}
      </div>
    </>
  );
}
