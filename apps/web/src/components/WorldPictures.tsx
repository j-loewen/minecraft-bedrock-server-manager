import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { ActionIcon, Alert, Anchor, Badge, Button, Card, FileButton, Group, Image, Loader, SimpleGrid, Stack, Switch, Text, TextInput } from '@mantine/core';
import { IconTrash, IconUpload } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { PICTURES_MAX_PIXELS, type PictureDto, type PicturesDto } from '@bedrock/shared';
import { errorMessage } from '../api';
import { picturesUrl, useAddons, useAddPicture, useDeletePicture, usePictures, useRenamePicture, useSetPictures } from '../data';
import { notifyError, notifyOk } from '../lib/notify';
import { ask, RestartNotice } from './RestartNotice';

/** The script modules that the picture frames use. */
const MODULES = ['@minecraft/server', '@minecraft/server-ui'];

/** Images that players can hang on walls in this world. Saved at once. */
export function WorldPictures({ name }: { name: string }) {
  const pictures = usePictures(name);
  if (!pictures.data) return pictures.isError ? <Alert color="red">{errorMessage(pictures.error)}</Alert> : <Loader />;
  return <Pictures world={name} data={pictures.data} />;
}

function Pictures({ world, data: { on, pictures } }: { world: string; data: PicturesDto }) {
  const { t } = useTranslation();
  const addons = useAddons().data;
  const setOn = useSetPictures();
  const add = useAddPicture();
  const [left, setLeft] = useState(0);
  const missing = addons ? MODULES.filter((m) => !addons.allowedModules.includes(m)) : [];
  const active = addons?.worlds.some((w) => w.world === world && w.active);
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
    <Stack>
      {active && <RestartNotice />}
      <Card withBorder>
        <Stack gap="sm">
          <Switch
            label={t('pictures.on')}
            description={t('pictures.onHint')}
            checked={on}
            disabled={setOn.isPending}
            onChange={() => (!on || ask(t('pictures.confirmOff'))) && setOn.mutate({ world, on: !on })}
          />
          {on && <Text size="sm">{t('pictures.howTo')}</Text>}
          {on && <Text size="xs" c="dimmed">{t('pictures.packHint')}</Text>}
          {on && missing.length > 0 && (
            <Text size="xs" c="orange">{t('addons.needsModules', { names: missing.join(', ') })} <Anchor component={Link} to="/addons" size="xs">{t('addons.toScripts')}</Anchor></Text>
          )}
        </Stack>
      </Card>
      <Card withBorder>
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
      </Card>
    </Stack>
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
