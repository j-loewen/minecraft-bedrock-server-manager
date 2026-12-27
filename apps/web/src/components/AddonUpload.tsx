import { useState } from 'react';
import { Button, FileButton, Group, Progress, Stack, Text } from '@mantine/core';
import { IconUpload } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { useUploadAddon } from '../data';
import { notifyOk } from '../lib/notify';

/** Installs a file with packs, or updates them. With a world, new packs are switched on in it. */
export function AddonUpload({ world }: { world?: string }) {
  const { t } = useTranslation();
  const upload = useUploadAddon();
  const [progress, setProgress] = useState(0);
  const percent = Math.floor(progress * 100);
  const send = (file: File | null) => {
    if (!file) return;
    setProgress(0);
    upload.mutate({ file, world, onProgress: setProgress }, { onSuccess: ({ names }) => notifyOk(t(world === undefined ? 'addons.uploaded' : 'addons.uploadedOn', { names: names.join(', ') })) });
  };
  return (
    <Stack gap="xs">
      <Group justify="space-between" wrap="nowrap">
        <Text size="sm" c="dimmed">{t(world === undefined ? 'addons.hint' : 'addons.worldHint')}</Text>
        <FileButton accept=".mcaddon,.mcpack,.zip" onChange={send}>
          {(props) => <Button {...props} style={{ flexShrink: 0 }} leftSection={<IconUpload size={16} />} loading={upload.isPending}>{t('addons.upload')}</Button>}
        </FileButton>
      </Group>
      {upload.isPending && (
        <div>
          <Text size="sm" mb={4}>{percent < 100 ? t('addons.uploading', { percent }) : t('addons.installing')}</Text>
          <Progress value={percent} animated striped={percent === 100} aria-label={t('addons.upload')} />
        </div>
      )}
    </Stack>
  );
}
