import { useState } from 'react';
import { ActionIcon, Badge, Button, FileButton, Group, Image, SimpleGrid, Stack, Text, TextInput } from '@mantine/core';
import { IconPhoto, IconTrash, IconUpload } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { PICTURES_MAX_PIXELS, type PictureDto, type PicturesDto } from '@bedrock/shared';
import { picturesUrl, useAddPicture, useDeletePicture, useRenamePicture, useSetPictures } from '../data';
import { notifyError, notifyOk } from '../lib/notify';
import { FeaturePanel } from './FeaturePanel';
import { ask } from './RestartNotice';

/** Images that players can hang on walls in this world. Saved at once. */
export function WorldPictures({ world, data: { on, pictures }, onOpen }: { world: string; data: PicturesDto; onOpen: () => void }) {
  const { t } = useTranslation();
  const setOn = useSetPictures();
  const add = useAddPicture();
  const [left, setLeft] = useState(0);
  const used = Math.ceil((pictures.reduce((sum, p) => sum + p.width * p.height, 0) / PICTURES_MAX_PIXELS) * 100);

  const send = async (files: File[]) => {
    if (!files.length) return;
    let added = 0;
    for (const [i, file] of files.entries()) {
      setLeft(files.length - i);
      // One that doesn't work says so, and the others go on.
      await add.mutateAsync({ world, file }).then(() => added++, notifyError);
    }
    setLeft(0);
    if (added) notifyOk(t('pictures.added', { count: added }));
  };

  return (
    <FeaturePanel
      id="pictures"
      icon={<IconPhoto size={22} />}
      title={t('pictures.title')}
      hint={t('pictures.onHint')}
      on={on}
      saving={setOn.isPending}
      onSwitch={() => (!on || ask(t('pictures.confirmOff'))) && setOn.mutate({ world, on: !on }, { onSuccess: () => !on && onOpen() })}
    >
      <Text size="sm" mb="md">{t('pictures.howTo')}</Text>
      <Group justify="space-between" wrap="nowrap" mb="md">
        <Text size="sm" c="dimmed">{t('pictures.hint')}</Text>
        <FileButton multiple accept="image/png,image/jpeg" onChange={(files) => void send(files)}>
          {(props) => <Button {...props} style={{ flexShrink: 0 }} leftSection={<IconUpload size={16} />} loading={left > 0}>{t('pictures.add')}</Button>}
        </FileButton>
      </Group>
      {left > 0 && <Text size="sm" mb="md">{t('pictures.uploading', { count: left })}</Text>}
      {pictures.length === 0 ? (
        <Text size="sm">{t('pictures.none')}</Text>
      ) : (
        <>
          <SimpleGrid cols={{ base: 2, xs: 3, sm: 4 }} spacing="md">
            {pictures.map((picture) => <PictureCard key={picture.id} world={world} picture={picture} />)}
          </SimpleGrid>
          <Badge mt="md" variant="light" color={used > 90 ? 'orange' : 'gray'}>{t('pictures.space', { percent: used })}</Badge>
        </>
      )}
    </FeaturePanel>
  );
}

function PictureCard({ world, picture: { id, name, width, height } }: { world: string; picture: PictureDto }) {
  const { t } = useTranslation();
  const rename = useRenamePicture();
  const remove = useDeletePicture();
  /** null: not being edited. */
  const [text, setText] = useState<string | null>(null);
  const save = () => {
    const next = text?.trim();
    if (next && next !== name) rename.mutate({ world, id, name: next }, { onSettled: () => setText(null) });
    else setText(null);
  };
  return (
    <Stack gap={4}>
      <Image src={`${picturesUrl(world)}/${id}/image`} alt={name} h={120} fit="contain" radius="sm" bg="var(--mantine-color-default-hover)" loading="lazy" />
      <Group gap={4} wrap="nowrap">
        <TextInput
          size="xs"
          style={{ flex: 1, minWidth: 0 }}
          aria-label={t('pictures.name', { name })}
          maxLength={64}
          value={text ?? name}
          disabled={rename.isPending}
          onChange={(e) => setText(e.currentTarget.value)}
          onBlur={save}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
          }}
        />
        <ActionIcon variant="subtle" color="red" loading={remove.isPending} aria-label={t('pictures.delete', { name })} onClick={() => ask(t('pictures.confirmDelete', { name })) && remove.mutate({ world, id })}>
          <IconTrash size={16} />
        </ActionIcon>
      </Group>
      <Text size="xs" c="dimmed">{width} × {height}</Text>
    </Stack>
  );
}
