import { useState, type FormEvent } from 'react';
import { Link, Navigate } from '@tanstack/react-router';
import { ActionIcon, Alert, Anchor, Badge, Button, Card, FileButton, Group, Loader, Menu, Modal, NumberInput, Progress, Select, Stack, Table, Text, TextInput, Title, Tooltip } from '@mantine/core';
import { IconAdjustments, IconArchive, IconCopy, IconDots, IconDownload, IconHistory, IconPencil, IconPlus, IconReplace, IconTrash, IconTrophy, IconUpload, IconUsers, IconWorld } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { DIFFICULTIES, type BackupDto, type ServerStatus, type WorldDto, type WorldsDto } from '@bedrock/shared';
import { errorMessage } from '../api';
import { useCan } from '../auth';
import { backupUrl, useBackupSettings, useCreateWorld, useDeleteBackup, useDeleteWorld, useRestoreBackup, useServer, useUploadWorld, useWorldAction, useWorlds, worldUrl } from '../data';
import { ask, restartNote } from '../components/RestartNotice';
import { dateTime, fileSize } from '../lib/format';
import { notifyOk } from '../lib/notify';

const WORLD_FILES = '.mcworld,.zip';

export function WorldsPage() {
  const { t } = useTranslation();
  const can = useCan();
  const { data: server } = useServer();
  const worlds = useWorlds();
  const upload = useUploadWorld();
  const [progress, setProgress] = useState(0);
  const [dialog, setDialog] = useState<{ kind: 'create' } | { kind: 'rename' | 'duplicate'; world: string } | null>(null);
  if (!can('worlds') || server?.state === 'not_installed') return <Navigate to="/" />;
  if (worlds.isError) return <Alert color="red">{errorMessage(worlds.error)}</Alert>;
  if (!worlds.data) return <Loader />;
  const { data } = worlds;

  const send = (file: File | null, replace?: WorldDto) => {
    if (!file) return;
    if (replace && !ask(t('worlds.confirmReplace', { name: replace.name, file: file.name }), replace.active ? restartNote(server) : '')) return;
    setProgress(0);
    upload.mutate(
      { file, replace: replace?.name, onProgress: setProgress },
      { onSuccess: ({ name }) => notifyOk(t(replace ? 'worlds.replaced' : 'worlds.uploaded', { name })) },
    );
  };
  const percent = Math.floor(progress * 100);
  const title = dialog?.kind === 'rename' ? t('worlds.renameTitle', { name: dialog.world }) : dialog?.kind === 'duplicate' ? t('worlds.duplicateTitle', { name: dialog.world }) : t('worlds.new');

  return (
    <Stack maw={1000}>
      <Group justify="space-between">
        <Title order={2}>{t('nav.worlds')}</Title>
        <Group gap="xs">
          <FileButton accept={WORLD_FILES} onChange={(file) => send(file)}>
            {(props) => <Button {...props} variant="default" leftSection={<IconUpload size={16} />} loading={upload.isPending}>{t('worlds.upload')}</Button>}
          </FileButton>
          <Button leftSection={<IconPlus size={16} />} onClick={() => setDialog({ kind: 'create' })}>{t('worlds.new')}</Button>
        </Group>
      </Group>
      <Text size="sm" c="dimmed">{t('worlds.uploadHint', { free: fileSize(data.free) })}</Text>
      {upload.isPending ? (
        <div>
          <Text size="sm" mb={4}>{percent < 100 ? t('worlds.uploading', { percent }) : t('worlds.unpacking')}</Text>
          <Progress value={percent} animated striped={percent === 100} aria-label={t('worlds.upload')} />
        </div>
      ) : (
        data.busy && <Group gap="xs"><Loader size="xs" /><Text size="sm">{t('worlds.busy')}</Text></Group>
      )}
      {data.worlds.map((world) => (
        <WorldCard key={world.name} world={world} server={server} onReplace={(file) => send(file, world)} onName={(kind) => setDialog({ kind, world: world.name })} />
      ))}
      <Backups data={data} server={server} />
      <Modal opened={dialog !== null} onClose={() => setDialog(null)} title={title}>
        {dialog?.kind === 'create' && <CreateForm note={restartNote(server)} onDone={() => setDialog(null)} />}
        {(dialog?.kind === 'rename' || dialog?.kind === 'duplicate') && (
          <NameForm
            kind={dialog.kind}
            world={dialog.world}
            note={dialog.kind === 'rename' && data.worlds.find((w) => w.name === dialog.world)?.active ? restartNote(server) : ''}
            onDone={() => setDialog(null)}
          />
        )}
      </Modal>
    </Stack>
  );
}

interface WorldCardProps {
  world: WorldDto;
  server: ServerStatus | undefined;
  onReplace: (file: File | null) => void;
  onName: (kind: 'rename' | 'duplicate') => void;
}

function WorldCard({ world, server, onReplace, onName }: WorldCardProps) {
  const { t } = useTranslation();
  const action = useWorldAction();
  const remove = useDeleteWorld();
  const { name, active } = world;
  const there = world.size !== null;
  return (
    <Card withBorder padding="md">
      <Group justify="space-between" wrap="nowrap">
        <Group gap="sm" wrap="nowrap" style={{ minWidth: 0 }}>
          <IconWorld size={24} stroke={1.5} style={{ flexShrink: 0 }} />
          <div style={{ minWidth: 0 }}>
            <Group gap="xs">
              {there ? (
                <Anchor renderRoot={(props) => <Link {...props} to="/worlds/$name" params={{ name }} />} c="inherit" fw={600} style={{ overflowWrap: 'anywhere' }}>{name}</Anchor>
              ) : (
                <Text fw={600} style={{ overflowWrap: 'anywhere' }}>{name}</Text>
              )}
              {active && <Badge size="sm" color="green" variant="light">{t('worlds.active')}</Badge>}
            </Group>
            <Text size="sm" c="dimmed">
              {there ? [fileSize(world.size!), world.modified && t('worlds.saved', { date: dateTime(world.modified) })].filter(Boolean).join(' · ') : t('worlds.notCreated')}
            </Text>
          </div>
        </Group>
        <Group gap="xs" wrap="nowrap">
          {!active && (
            <Button
              size="xs"
              variant="light"
              loading={action.isPending}
              onClick={() => ask(t('worlds.confirmUse', { name }), restartNote(server)) && action.mutate({ world: name, action: 'activate' }, { onSuccess: () => notifyOk(t('worlds.used', { name })) })}
            >
              {t('worlds.use')}
            </Button>
          )}
          {there && (
            <FileButton accept={WORLD_FILES} onChange={onReplace}>
              {(file) => (
                <Menu position="bottom-end" width={230}>
                  <Menu.Target>
                    <ActionIcon variant="default" size="lg" aria-label={t('worlds.actionsFor', { name })} loading={action.isPending || remove.isPending}><IconDots size={16} /></ActionIcon>
                  </Menu.Target>
                  <Menu.Dropdown>
                    <Menu.Item renderRoot={(props) => <Link {...props} to="/worlds/$name" params={{ name }} />} leftSection={<IconAdjustments size={16} />}>{t('options.menu')}</Menu.Item>
                    <Menu.Item leftSection={<IconArchive size={16} />} onClick={() => action.mutate({ world: name, action: 'backup' }, { onSuccess: () => notifyOk(t('worlds.backupMade')) })}>
                      {t('worlds.backupNow')}
                    </Menu.Item>
                    <Menu.Item component="a" href={`${worldUrl(name)}/download`} download leftSection={<IconDownload size={16} />}>{t('worlds.download')}</Menu.Item>
                    <Menu.Item leftSection={<IconReplace size={16} />} onClick={file.onClick}>{t('worlds.replace')}</Menu.Item>
                    <Menu.Item leftSection={<IconPencil size={16} />} onClick={() => onName('rename')}>{t('worlds.rename')}</Menu.Item>
                    <Menu.Item leftSection={<IconCopy size={16} />} onClick={() => onName('duplicate')}>{t('worlds.duplicate')}</Menu.Item>
                    {!active && (
                      <Menu.Item
                        color="red"
                        leftSection={<IconTrash size={16} />}
                        onClick={() => ask(t('worlds.confirmDelete', { name })) && remove.mutate(name, { onSuccess: () => notifyOk(t('worlds.deleted', { name })) })}
                      >
                        {t('common.delete')}
                      </Menu.Item>
                    )}
                  </Menu.Dropdown>
                </Menu>
              )}
            </FileButton>
          )}
        </Group>
      </Group>
      <Facts world={world} server={server} />
    </Card>
  );
}

/** What kind of world it is, and who is there. */
function Facts({ world: { active, gameMode, difficulty, noAchievements }, server }: { world: WorldDto; server: ServerStatus | undefined }) {
  const { t } = useTranslation();
  const look = { size: 'sm', variant: 'light', color: 'gray', tt: 'none' } as const;
  const online = server?.players.length ?? 0;
  const known = DIFFICULTIES.find((d) => d === difficulty);
  return (
    <Group gap={6} mt="xs" pl={36}>
      {active && server && (
        <Badge {...look} color={online ? 'green' : 'gray'} leftSection={<IconUsers size={12} />}>
          {server.allowList ? t('worlds.onlineAllowed', { online, allowed: server.allowListCount }) : t('worlds.onlineMax', { online, max: server.maxPlayers })}
        </Badge>
      )}
      {gameMode && <Badge {...look}>{t(`worlds.modes.${gameMode}`)}</Badge>}
      {known && <Badge {...look}>{t(`worlds.difficulties.${known}`)}</Badge>}
      {noAchievements && (
        <Tooltip multiline maw={320} events={{ hover: true, focus: true, touch: true }} disabled={!noAchievements.length} label={noAchievements.map((reason) => t(`worlds.noAchievements.${reason}`)).join(' ')}>
          <Badge {...look} color={noAchievements.length ? 'orange' : 'green'} leftSection={<IconTrophy size={12} />} tabIndex={noAchievements.length ? 0 : undefined}>
            {t(noAchievements.length ? 'worlds.achievementsOff' : 'worlds.achievementsOn')}
          </Badge>
        </Tooltip>
      )}
    </Group>
  );
}

function FormEnd({ label, note, pending, onCancel }: { label: string; note: string; pending: boolean; onCancel: () => void }) {
  const { t } = useTranslation();
  return (
    <>
      {note && <Text size="sm" c="orange">{note}</Text>}
      <Group justify="flex-end">
        <Button variant="default" onClick={onCancel}>{t('common.cancel')}</Button>
        <Button type="submit" loading={pending}>{label}</Button>
      </Group>
    </>
  );
}

function CreateForm({ note, onDone }: { note: string; onDone: () => void }) {
  const { t } = useTranslation();
  const create = useCreateWorld();
  const [name, setName] = useState('');
  const [seed, setSeed] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate({ name, seed }, { onSuccess: () => { notifyOk(t('worlds.created', { name: name.trim() })); onDone(); } });
  };
  return (
    <form onSubmit={submit}>
      <Stack>
        <Text size="sm" c="dimmed">{t('worlds.createHint')}</Text>
        <TextInput label={t('worlds.name')} required maxLength={64} data-autofocus value={name} onChange={(e) => setName(e.currentTarget.value)} />
        <TextInput label={t('worlds.seed')} description={t('worlds.seedHint')} maxLength={100} value={seed} onChange={(e) => setSeed(e.currentTarget.value)} />
        <FormEnd label={t('common.create')} note={note} pending={create.isPending} onCancel={onDone} />
      </Stack>
    </form>
  );
}

function NameForm({ kind, world, note, onDone }: { kind: 'rename' | 'duplicate'; world: string; note: string; onDone: () => void }) {
  const { t } = useTranslation();
  const action = useWorldAction();
  const [name, setName] = useState(kind === 'rename' ? world : t('worlds.copyOf', { name: world }));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    action.mutate({ world, action: kind, name }, { onSuccess: onDone });
  };
  return (
    <form onSubmit={submit}>
      <Stack>
        <TextInput label={t('worlds.name')} required maxLength={64} data-autofocus value={name} onChange={(e) => setName(e.currentTarget.value)} />
        <FormEnd label={t(`worlds.${kind}`)} note={note} pending={action.isPending} onCancel={onDone} />
      </Stack>
    </form>
  );
}

function Backups({ data, server }: { data: WorldsDto; server: ServerStatus | undefined }) {
  const { t } = useTranslation();
  return (
    <Card withBorder>
      <Title order={3} size="h4" mb="md">{t('backups.title')}</Title>
      <Schedule data={data} />
      {data.backups.length === 0 ? (
        <Text c="dimmed" mt="md">{t('backups.none')}</Text>
      ) : (
        <Table.ScrollContainer minWidth={640} mt="md">
          <Table verticalSpacing="xs">
            <Table.Thead>
              <Table.Tr>
                <Table.Th>{t('backups.world')}</Table.Th>
                <Table.Th>{t('backups.made')}</Table.Th>
                <Table.Th>{t('backups.reason')}</Table.Th>
                <Table.Th>{t('backups.size')}</Table.Th>
                <Table.Th />
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {data.backups.map((b) => <BackupRow key={b.id} backup={b} exists={data.worlds.some((w) => w.size !== null && w.name === b.world)} note={data.worlds.some((w) => w.active && w.name === b.world) ? restartNote(server) : ''} />)}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      )}
    </Card>
  );
}

const INTERVALS = [0, 1, 3, 6, 12, 24, 72, 168];

function Schedule({ data: { settings } }: { data: WorldsDto }) {
  const { t } = useTranslation();
  const save = useBackupSettings();
  const [keep, setKeep] = useState<string | number>(settings.keep);
  const label = (h: number) => (h === 0 ? t('backups.never') : h % 24 === 0 ? t('backups.days', { count: h / 24 }) : t('backups.hours', { count: h }));
  const saved = { onSuccess: () => notifyOk(t('backups.saved')) };
  const intervals = INTERVALS.includes(settings.everyHours) ? INTERVALS : [...INTERVALS, settings.everyHours].sort((a, b) => a - b);
  return (
    <>
      <Group align="flex-end">
        <Select
          label={t('backups.every')}
          w={190}
          allowDeselect={false}
          data={intervals.map((h) => ({ value: String(h), label: label(h) }))}
          value={String(settings.everyHours)}
          disabled={save.isPending}
          onChange={(v) => v !== null && save.mutate({ ...settings, everyHours: Number(v) }, saved)}
        />
        <NumberInput label={t('backups.keep')} w={130} min={1} max={1000} allowDecimal={false} value={keep} onChange={setKeep} />
        {typeof keep === 'number' && keep !== settings.keep && (
          <Button variant="default" loading={save.isPending} onClick={() => save.mutate({ ...settings, keep }, saved)}>{t('common.save')}</Button>
        )}
      </Group>
      <Text size="xs" c="dimmed" mt="xs">{t('backups.hint')}</Text>
    </>
  );
}

function BackupRow({ backup: b, exists, note }: { backup: BackupDto; exists: boolean; note: string }) {
  const { t } = useTranslation();
  const restore = useRestoreBackup();
  const remove = useDeleteBackup();
  const values = { name: b.world, date: dateTime(b.createdAt) };
  return (
    <Table.Tr>
      <Table.Td><Text size="sm" fw={500}>{b.world}</Text></Table.Td>
      <Table.Td><Text size="sm">{values.date}</Text></Table.Td>
      <Table.Td><Text size="sm">{t(`backups.kinds.${b.kind}`)}</Text></Table.Td>
      <Table.Td><Text size="sm">{fileSize(b.size)}</Text></Table.Td>
      <Table.Td>
        <Group gap={4} wrap="nowrap" justify="flex-end">
          <Tooltip label={t('backups.restore')}>
            <ActionIcon variant="subtle" aria-label={t('backups.restoreLabel', values)} loading={restore.isPending} onClick={() => ask(t(exists ? 'backups.confirmRestore' : 'backups.confirmBringBack', values), note) && restore.mutate(b.id, { onSuccess: () => notifyOk(t('backups.restored', values)) })}>
              <IconHistory size={16} />
            </ActionIcon>
          </Tooltip>
          <Tooltip label={t('worlds.download')}>
            <ActionIcon component="a" href={`${backupUrl(b.id)}/download`} download variant="subtle" aria-label={t('backups.downloadLabel', values)}><IconDownload size={16} /></ActionIcon>
          </Tooltip>
          <Tooltip label={t('common.delete')}>
            <ActionIcon variant="subtle" color="red" aria-label={t('backups.deleteLabel', values)} loading={remove.isPending} onClick={() => ask(t('backups.confirmDelete', values)) && remove.mutate(b.id)}>
              <IconTrash size={16} />
            </ActionIcon>
          </Tooltip>
        </Group>
      </Table.Td>
    </Table.Tr>
  );
}
