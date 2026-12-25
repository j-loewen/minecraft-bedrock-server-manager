import { useState, type FormEvent } from 'react';
import { Navigate } from '@tanstack/react-router';
import { Alert, Badge, Button, Card, Group, Loader, Modal, Select, Stack, Switch, Table, Text, TextInput, Title, Tooltip } from '@mantine/core';
import { IconDoorExit, IconPlus } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { PLAYER_LEVELS, type PlayerDto, type PlayerLevel, type PlayersDto } from '@bedrock/shared';
import { errorMessage } from '../api';
import { useCan } from '../auth';
import { useAllowlistAdd, useAllowlistRemove, useKick, usePlayerLevel, usePlayers, useSaveSettings, useServer } from '../data';
import { dateTime, duration } from '../lib/format';
import { notifyOk } from '../lib/notify';

export function PlayersPage() {
  const { t } = useTranslation();
  const can = useCan();
  const { data: server } = useServer();
  const players = usePlayers();
  const [kicking, setKicking] = useState<PlayerDto | null>(null);
  if (!can('players') || server?.state === 'not_installed') return <Navigate to="/" />;
  if (players.isError) return <Alert color="red">{errorMessage(players.error)}</Alert>;
  if (!players.data) return <Loader />;
  const sorted = [...players.data.players].sort(
    (a, b) => Number(b.online) - Number(a.online) || (b.lastSeen ?? '').localeCompare(a.lastSeen ?? '') || (a.name ?? '').localeCompare(b.name ?? ''),
  );
  return (
    <Stack maw={1000}>
      <Title order={2}>{t('nav.players')}</Title>
      <AllowlistCard data={players.data} />
      {sorted.length === 0 ? (
        <Text c="dimmed">{t('players.none')}</Text>
      ) : (
        <>
          <Table.ScrollContainer minWidth={720}>
            <Table verticalSpacing="sm">
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>{t('players.player')}</Table.Th>
                  <Table.Th>{t('players.allowlist')}</Table.Th>
                  <Table.Th>{t('players.level')}</Table.Th>
                  <Table.Th>{t('players.lastSeen')}</Table.Th>
                  <Table.Th>{t('players.played')}</Table.Th>
                  <Table.Th />
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {sorted.map((p) => <PlayerRow key={p.xuid ?? p.name} player={p} defaultLevel={players.data.defaultLevel} onKick={() => setKicking(p)} />)}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
          <Text size="xs" c="dimmed">{t('players.levelHint')}</Text>
        </>
      )}
      <Modal opened={kicking !== null} onClose={() => setKicking(null)} title={t('players.kickTitle', { name: kicking?.name })}>
        {kicking && <KickForm player={kicking} onDone={() => setKicking(null)} />}
      </Modal>
    </Stack>
  );
}

function AllowlistCard({ data }: { data: PlayersDto }) {
  const { t } = useTranslation();
  const can = useCan();
  const add = useAllowlistAdd();
  const settings = useSaveSettings();
  const [name, setName] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    add.mutate({ name }, { onSuccess: () => { notifyOk(t('players.added', { name: name.trim() })); setName(''); } });
  };
  return (
    <Card withBorder>
      <Stack>
        <Group justify="space-between">
          <Text size="sm">{t(data.allowListOn ? 'players.listOn' : 'players.listOff')}</Text>
          {can('settings') && (
            <Button size="xs" variant="default" loading={settings.isPending} onClick={() => settings.mutate({ changes: { 'allow-list': String(!data.allowListOn) } })}>
              {t(data.allowListOn ? 'players.turnOff' : 'players.turnOn')}
            </Button>
          )}
        </Group>
        <form onSubmit={submit}>
          <Group align="flex-end" gap="xs">
            <TextInput label={t('players.addLabel')} placeholder={t('players.addHint')} required maxLength={32} value={name} onChange={(e) => setName(e.currentTarget.value)} style={{ flex: '0 1 320px' }} />
            <Button type="submit" leftSection={<IconPlus size={16} />} loading={add.isPending}>{t('common.add')}</Button>
          </Group>
        </form>
      </Stack>
    </Card>
  );
}

function PlayerRow({ player: p, defaultLevel, onKick }: { player: PlayerDto; defaultLevel: PlayerLevel; onKick: () => void }) {
  const { t } = useTranslation();
  const add = useAllowlistAdd();
  const remove = useAllowlistRemove();
  const level = usePlayerLevel();
  const name = p.name ?? t('players.unknown');
  return (
    <Table.Tr>
      <Table.Td>
        <Group gap="xs">
          <Text size="sm" fw={500}>{name}</Text>
          {p.online && <Badge size="sm" color="green" variant="light">{t('players.online')}</Badge>}
        </Group>
        {p.xuid && !p.name && <Text size="xs" c="dimmed">{p.xuid}</Text>}
      </Table.Td>
      <Table.Td>
        <Switch
          aria-label={t('players.onList', { name })}
          checked={p.allowlisted}
          disabled={!p.name || add.isPending || remove.isPending}
          onChange={() => (p.allowlisted ? remove.mutate({ name: p.name, xuid: p.xuid }) : add.mutate({ name: p.name! }))}
        />
      </Table.Td>
      <Table.Td>
        <Tooltip label={t('players.needsJoin')} disabled={p.xuid !== null}>
          <Select
            size="xs"
            w={170}
            aria-label={`${t('players.level')}: ${name}`}
            data={[{ value: '', label: t('players.defaultLevel', { level: t(`players.levels.${defaultLevel}`) }) }, ...PLAYER_LEVELS.map((value) => ({ value, label: t(`players.levels.${value}`) }))]}
            value={p.level ?? ''}
            allowDeselect={false}
            disabled={p.xuid === null || level.isPending}
            onChange={(v) => level.mutate({ xuid: p.xuid!, level: (v as PlayerLevel | '') || null })}
          />
        </Tooltip>
      </Table.Td>
      <Table.Td><Text size="sm">{p.lastSeen ? dateTime(p.lastSeen) : t('players.never')}</Text></Table.Td>
      <Table.Td><Text size="sm">{p.playSeconds > 0 || p.lastSeen ? duration(p.playSeconds * 1000) : ''}</Text></Table.Td>
      <Table.Td>
        {p.online && p.xuid && <Button size="xs" color="red" variant="light" leftSection={<IconDoorExit size={14} />} onClick={onKick}>{t('players.kick')}</Button>}
      </Table.Td>
    </Table.Tr>
  );
}

function KickForm({ player, onDone }: { player: PlayerDto; onDone: () => void }) {
  const { t } = useTranslation();
  const kick = useKick();
  const [reason, setReason] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    kick.mutate({ xuid: player.xuid!, reason }, { onSuccess: () => { notifyOk(t('players.kicked', { name: player.name })); onDone(); } });
  };
  return (
    <form onSubmit={submit}>
      <Stack>
        <TextInput label={t('players.kickReason')} description={t('players.kickReasonHint')} maxLength={200} data-autofocus value={reason} onChange={(e) => setReason(e.currentTarget.value)} />
        <Text size="sm" c="dimmed">{t('players.kickHint')}</Text>
        <Group justify="flex-end">
          <Button variant="default" onClick={onDone}>{t('common.cancel')}</Button>
          <Button type="submit" color="red" loading={kick.isPending}>{t('players.kick')}</Button>
        </Group>
      </Stack>
    </form>
  );
}
