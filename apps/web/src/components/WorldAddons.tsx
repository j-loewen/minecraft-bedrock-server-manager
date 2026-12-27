import type { ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { ActionIcon, Alert, Anchor, Card, Group, Loader, Stack, Switch, Text, Title } from '@mantine/core';
import { IconArrowDown, IconArrowUp } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { PACK_TYPES, type AddonsDto, type PackDto, type PackType, type WorldPacksDto } from '@bedrock/shared';
import { errorMessage } from '../api';
import { useAddons, useWorldPacks } from '../data';
import { AddonUpload } from './AddonUpload';
import { PackInfo } from './PackInfo';
import { RestartNotice } from './RestartNotice';

/** Which packs a world uses, and in which order. Saved at once. */
export function WorldAddons({ name, onExperiments }: { name: string; onExperiments: () => void }) {
  const addons = useAddons();
  if (!addons.data) return addons.isError ? <Alert color="red">{errorMessage(addons.error)}</Alert> : <Loader />;
  const world = addons.data.worlds.find((w) => w.world === name);
  if (!world) return <Loader />;
  return (
    <Stack>
      {world.active && <RestartNotice />}
      <AddonUpload world={name} />
      {PACK_TYPES.map((type) => <Packs key={type} type={type} data={addons.data} world={world} onExperiments={onExperiments} />)}
    </Stack>
  );
}

function Packs({ type, data, world, onExperiments }: { type: PackType; data: AddonsDto; world: WorldPacksDto; onExperiments: () => void }) {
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
  const row = { data, world, busy: save.isPending, onExperiments };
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
            <PackRow key={id} {...row} id={id} pack={pack} on onToggle={() => change(ids.filter((x) => x !== id))}>
              <ActionIcon variant="subtle" color="gray" disabled={i === 0 || save.isPending} aria-label={t('addons.up', { name })} onClick={() => move(i, -1)}><IconArrowUp size={16} /></ActionIcon>
              <ActionIcon variant="subtle" color="gray" disabled={i === ids.length - 1 || save.isPending} aria-label={t('addons.down', { name })} onClick={() => move(i, 1)}><IconArrowDown size={16} /></ActionIcon>
            </PackRow>
          );
        })}
        {off.map((pack) => <PackRow key={pack.id} {...row} id={pack.id} pack={pack} on={false} onToggle={() => change([pack.id, ...ids])} />)}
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
  onExperiments: () => void;
  children?: ReactNode;
}

function PackRow({ id, pack, data, world, on, busy, onToggle, onExperiments, children }: PackRowProps) {
  const { t } = useTranslation();
  const used = [...world.behavior, ...world.resource];
  const needs = on ? (pack?.needs ?? []).filter((n) => !used.includes(n)).map((n) => data.packs.find((p) => p.id === n)?.name ?? n) : [];
  const modules = on ? (pack?.modules ?? []).filter((m) => m.startsWith('@minecraft/') && !data.allowedModules.includes(m)) : [];
  return (
    <Group justify="space-between" wrap="nowrap" align="flex-start">
      <Group gap="sm" wrap="nowrap" align="flex-start" style={{ minWidth: 0 }}>
        <Switch mt={8} checked={on} disabled={busy} aria-label={t('addons.on', { name: pack?.name ?? id })} onChange={onToggle} />
        <PackInfo id={id} pack={pack}>
          {needs.length > 0 && <Text size="xs" c="orange">{t('addons.needs', { names: needs.join(', ') })}</Text>}
          {on && pack?.beta && world.betaApis === false && (
            <Text size="xs" c="orange">{t('addons.needsBeta')} <Anchor component="button" type="button" size="xs" onClick={onExperiments}>{t('addons.toExperiments')}</Anchor></Text>
          )}
          {modules.length > 0 && <Text size="xs" c="orange">{t('addons.needsModules', { names: modules.join(', ') })} <Anchor component={Link} to="/addons" size="xs">{t('addons.toScripts')}</Anchor></Text>}
        </PackInfo>
      </Group>
      <Group gap={2} wrap="nowrap">{children}</Group>
    </Group>
  );
}
