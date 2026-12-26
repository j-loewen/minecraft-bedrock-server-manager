import { useState, type ReactNode } from 'react';
import { Link, Navigate } from '@tanstack/react-router';
import { ActionIcon, Alert, Anchor, Avatar, Badge, Button, Card, Checkbox, FileButton, Group, Loader, Progress, Select, SimpleGrid, Stack, Switch, Text, Textarea, Title, Tooltip } from '@mantine/core';
import { IconArrowDown, IconArrowUp, IconPuzzle, IconTrash, IconUpload } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { PACK_TYPES, SCRIPT_MODULES, type AddonsDto, type PackDto, type PackType, type WorldPacksDto } from '@bedrock/shared';
import { errorMessage } from '../api';
import { useCan } from '../auth';
import { ask, restartNote, RestartNotice } from '../components/RestartNotice';
import { packUrl, useAddons, useDeletePack, useScriptConfig, useServer, useUploadAddon, useWorldPacks } from '../data';
import { fileSize } from '../lib/format';
import { notifyOk } from '../lib/notify';

export function AddonsPage() {
  const { t } = useTranslation();
  const can = useCan();
  const { data: server } = useServer();
  const addons = useAddons();
  const upload = useUploadAddon();
  const [progress, setProgress] = useState(0);
  const [chosen, setChosen] = useState<string | null>(null);
  if (!can('worlds') || server?.state === 'not_installed') return <Navigate to="/" />;
  if (addons.isError) return <Alert color="red">{errorMessage(addons.error)}</Alert>;
  if (!addons.data) return <Loader />;
  const { data } = addons;
  const world = data.worlds.find((w) => w.world === chosen) ?? data.worlds.find((w) => w.active) ?? data.worlds[0];
  const percent = Math.floor(progress * 100);

  const send = (file: File | null) => {
    if (!file || !world) return;
    setProgress(0);
    upload.mutate({ file, world: world.world, onProgress: setProgress }, { onSuccess: ({ names }) => notifyOk(t('addons.uploaded', { names: names.join(', ') })) });
  };

  return (
    <Stack maw={1000}>
      <Group justify="space-between">
        <Title order={2}>{t('nav.addons')}</Title>
        <FileButton accept=".mcaddon,.mcpack,.zip" onChange={send}>
          {(props) => <Button {...props} leftSection={<IconUpload size={16} />} disabled={!world} loading={upload.isPending}>{t('addons.upload')}</Button>}
        </FileButton>
      </Group>
      <RestartNotice />
      {upload.isPending && (
        <div>
          <Text size="sm" mb={4}>{percent < 100 ? t('addons.uploading', { percent }) : t('addons.installing')}</Text>
          <Progress value={percent} animated striped={percent === 100} aria-label={t('addons.upload')} />
        </div>
      )}
      {world && (
        <Select
          label={t('addons.world')}
          description={t('addons.hint')}
          inputWrapperOrder={['label', 'input', 'description']}
          allowDeselect={false}
          maw={400}
          data={data.worlds.map((w) => ({ value: w.world, label: w.active ? t('addons.activeWorld', { name: w.world }) : w.world }))}
          value={world.world}
          onChange={setChosen}
        />
      )}
      {world && PACK_TYPES.map((type) => <Packs key={type} type={type} data={data} world={world} />)}
      <Text size="sm" c="dimmed">{t('addons.experiments')} <Anchor component={Link} to="/worlds" size="sm">{t('addons.toWorlds')}</Anchor></Text>
      <Scripts data={data} />
    </Stack>
  );
}

function Packs({ type, data, world }: { type: PackType; data: AddonsDto; world: WorldPacksDto }) {
  const { t } = useTranslation();
  const save = useWorldPacks();
  const ids = world[type];
  const packs = data.packs.filter((p) => p.type === type && (p.world === null || p.world === world.world));
  // The world's own copy goes first if a pack is there twice.
  const byId = (id: string) => packs.find((p) => p.id === id && p.world) ?? packs.find((p) => p.id === id);
  const off = packs.filter((p, i) => !ids.includes(p.id) && packs.findIndex((q) => q.id === p.id) === i);
  const change = (next: string[]) => save.mutate({ world: world.world, behavior: world.behavior, resource: world.resource, [type]: next });
  const move = (i: number, by: number) => {
    const next = [...ids];
    [next[i], next[i + by]] = [next[i + by]!, next[i]!];
    change(next);
  };
  return (
    <Card withBorder>
      <Title order={3} size="h4">{t(`addons.${type}`)}</Title>
      <Text size="sm" c="dimmed" mb="md">{t(`addons.${type}Hint`)}</Text>
      {ids.length + off.length === 0 && <Text size="sm">{t('addons.none')}</Text>}
      <Stack gap="md">
        {ids.map((id, i) => {
          const pack = byId(id);
          const name = pack?.name ?? id;
          return (
            <PackRow key={id} id={id} pack={pack} data={data} world={world} busy={save.isPending} on onToggle={() => change(ids.filter((x) => x !== id))}>
              <ActionIcon variant="subtle" color="gray" disabled={i === 0 || save.isPending} aria-label={t('addons.up', { name })} onClick={() => move(i, -1)}><IconArrowUp size={16} /></ActionIcon>
              <ActionIcon variant="subtle" color="gray" disabled={i === ids.length - 1 || save.isPending} aria-label={t('addons.down', { name })} onClick={() => move(i, 1)}><IconArrowDown size={16} /></ActionIcon>
            </PackRow>
          );
        })}
        {off.map((pack) => <PackRow key={pack.id} id={pack.id} pack={pack} data={data} world={world} busy={save.isPending} on={false} onToggle={() => change([pack.id, ...ids])} />)}
      </Stack>
    </Card>
  );
}

interface PackRowProps {
  id: string;
  /** undefined: the world lists it, but it is not there. */
  pack: PackDto | undefined;
  data: AddonsDto;
  world: WorldPacksDto;
  on: boolean;
  busy: boolean;
  onToggle: () => void;
  children?: ReactNode;
}

function PackRow({ id, pack, data, world, on, busy, onToggle, children }: PackRowProps) {
  const { t } = useTranslation();
  const { data: server } = useServer();
  const remove = useDeletePack();
  const name = pack?.name ?? id;
  const used = [...world.behavior, ...world.resource];
  const needs = on ? (pack?.needs ?? []).filter((n) => !used.includes(n)).map((n) => data.packs.find((p) => p.id === n)?.name ?? n) : [];
  const modules = on ? (pack?.modules ?? []).filter((m) => m.startsWith('@minecraft/') && !data.allowedModules.includes(m)) : [];
  return (
    <Group justify="space-between" wrap="nowrap" align="flex-start">
      <Group gap="sm" wrap="nowrap" align="flex-start" style={{ minWidth: 0 }}>
        <Switch mt={8} checked={on} disabled={busy} aria-label={t('addons.on', { name })} onChange={onToggle} />
        <Avatar src={pack?.hasIcon && pack.world === null ? `${packUrl(id)}/icon` : null} radius="sm" alt=""><IconPuzzle size={20} /></Avatar>
        <div style={{ minWidth: 0 }}>
          <Group gap="xs">
            <Text size="sm" fw={600} style={{ overflowWrap: 'anywhere' }}>{name}</Text>
            {pack ? <Text size="xs" c="dimmed">{pack.version} · {fileSize(pack.size)}</Text> : <Badge size="sm" color="red" variant="light">{t('addons.missing')}</Badge>}
            {pack?.world && <Badge size="sm" color="gray" variant="light">{t('addons.ownPack')}</Badge>}
          </Group>
          <Text size="xs" c="dimmed" lineClamp={2}>{pack ? pack.description : t('addons.missingHint')}</Text>
          {needs.length > 0 && <Text size="xs" c="orange">{t('addons.needs', { names: needs.join(', ') })}</Text>}
          {on && pack?.beta && world.betaApis === false && <Text size="xs" c="orange">{t('addons.needsBeta')}</Text>}
          {modules.length > 0 && <Text size="xs" c="orange">{t('addons.needsModules', { names: modules.join(', ') })}</Text>}
        </div>
      </Group>
      <Group gap={2} wrap="nowrap">
        {children}
        {pack && pack.world === null && (
          <Tooltip label={t('common.delete')}>
            <ActionIcon
              variant="subtle"
              color="red"
              aria-label={t('addons.delete', { name })}
              loading={remove.isPending}
              onClick={() => {
                const inUse = data.worlds.some((w) => w.active && w[pack.type].includes(id));
                if (ask(t('addons.confirmDelete', { name }), inUse ? restartNote(server) : '')) remove.mutate(id, { onSuccess: () => notifyOk(t('addons.deleted', { name })) });
              }}
            >
              <IconTrash size={16} />
            </ActionIcon>
          </Tooltip>
        )}
      </Group>
    </Group>
  );
}

function Scripts({ data }: { data: AddonsDto }) {
  const { t } = useTranslation();
  const save = useScriptConfig();
  const [draft, setDraft] = useState<{ modules: string[]; variables: string } | null>(null);
  const { modules, variables } = draft ?? { modules: data.allowedModules, variables: data.variables };
  const known = [...new Set([...SCRIPT_MODULES, ...data.allowedModules])];
  return (
    <Card withBorder>
      <Title order={3} size="h4">{t('addons.scripts')}</Title>
      <Text size="sm" c="dimmed" mb="md">{t('addons.scriptsHint')}</Text>
      <Stack>
        <Checkbox.Group label={t('addons.modules')} description={t('addons.netHint')} value={modules} onChange={(next) => setDraft({ modules: next, variables })}>
          <SimpleGrid cols={{ base: 1, xs: 2, md: 3 }} spacing="xs" mt="xs">
            {known.map((m) => <Checkbox key={m} value={m} label={m} />)}
          </SimpleGrid>
        </Checkbox.Group>
        <Textarea
          label={t('addons.variables')}
          description={t('addons.variablesHint')}
          autosize
          minRows={2}
          maxRows={16}
          spellCheck={false}
          styles={{ input: { fontFamily: 'var(--mantine-font-family-monospace)' } }}
          value={variables}
          onChange={(e) => setDraft({ modules, variables: e.currentTarget.value })}
        />
        {draft && (
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setDraft(null)}>{t('common.cancel')}</Button>
            <Button loading={save.isPending} onClick={() => save.mutate({ allowedModules: modules, variables }, { onSuccess: () => { setDraft(null); notifyOk(t('addons.saved')); } })}>{t('common.save')}</Button>
          </Group>
        )}
      </Stack>
    </Card>
  );
}
