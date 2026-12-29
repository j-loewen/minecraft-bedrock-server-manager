import { useState } from 'react';
import { Link, Navigate, useBlocker, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { ActionIcon, Alert, Anchor, Badge, Button, Card, Group, Loader, NumberInput, SegmentedControl, SimpleGrid, Stack, Switch, Tabs, Text, TextInput, Title, Tooltip } from '@mantine/core';
import { IconArrowLeft, IconCopy, IconMap2 } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { CHEAT_RULES, DIFFICULTIES, GAME_MODES, type ServerStatus, type WorldOptionsDto, type WorldOptionsInput } from '@bedrock/shared';
import { errorMessage } from '../api';
import { useCan } from '../auth';
import { Rules } from '../components/QuickActions';
import { ask, restartNote } from '../components/RestartNotice';
import { WorldAddons } from '../components/WorldAddons';
import { WorldFeatures } from '../components/WorldFeatures';
import { SaveBar } from '../components/SaveBar';
import { useSaveWorldOptions, useServer, useWorldOptions } from '../data';
import { copyText } from '../lib/clipboard';
import { notifyError, notifyOk } from '../lib/notify';

/** A website that draws the untouched world of a seed. It gets the seed and the spawn point, but only when the link is opened. */
const seedMapUrl = (seed: string, { x, z }: WorldOptionsDto['spawn']) =>
  `https://wkd.gg/minecraft/world-explorer/?${new URLSearchParams({ seed, edition: 'bedrock', latest: 'release', x: String(x), z: String(z) })}`;

export const WORLD_TABS = ['general', 'rules', 'cheats', 'addons', 'features', 'experiments'] as const;
export type WorldTab = (typeof WORLD_TABS)[number];

/** The options of one world, whether the server uses it or not. */
export function WorldOptionsPage() {
  const { t } = useTranslation();
  const can = useCan();
  const { name } = useParams({ from: '/app/worlds/$name' });
  const { data: server } = useServer();
  if (!can('worlds') || server?.state === 'not_installed') return <Navigate to="/" />;
  return (
    <Stack maw={900}>
      <div>
        <Anchor component={Link} to="/worlds" size="sm"><Group gap={4}><IconArrowLeft size={14} />{t('nav.worlds')}</Group></Anchor>
        <Title order={2} style={{ overflowWrap: 'anywhere' }}>{t('options.title', { name })}</Title>
      </div>
      {/* Edits belong to one world. */}
      <Options key={name} world={name} server={server} />
    </Stack>
  );
}

function Options({ world, server }: { world: string; server: ServerStatus | undefined }) {
  const options = useWorldOptions(world);
  // Asked again while someone edits: a failure then (the server restarts) doesn't take the form away.
  if (options.data) return <Form world={world} server={server} options={options.data} />;
  return options.isError ? <Alert color="red">{errorMessage(options.error)}</Alert> : <Loader />;
}

interface Edits {
  experiments: Record<string, boolean>;
  rules: Record<string, boolean | number>;
  spawn: Partial<Record<'x' | 'y' | 'z', string | number>>;
  gameMode?: WorldOptionsInput['gameMode'];
  hardcore?: boolean;
  difficulty?: WorldOptionsInput['difficulty'];
  cheats?: boolean;
}
const NO_EDITS: Edits = { experiments: {}, rules: {}, spawn: {} };

function Form({ world, server, options }: { world: string; server: ServerStatus | undefined; options: WorldOptionsDto }) {
  const { t, i18n } = useTranslation();
  const save = useSaveWorldOptions();
  // In the address, so that other pages can link to a tab.
  const { tab = 'general' } = useSearch({ from: '/app/worlds/$name' });
  const navigate = useNavigate();
  const setTab = (next: WorldTab) => void navigate({ to: '/worlds/$name', params: { name: world }, search: { tab: next }, replace: true });
  const [edits, setEdits] = useState(NO_EDITS);
  const edit = (more: Partial<Edits>) => setEdits({ ...edits, ...more });

  // Only what is different is sent: the rest may have changed meanwhile.
  const experiments = options.experiments.filter((e) => (edits.experiments[e.id] ?? e.on) !== e.on);
  const spawn = { x: options.spawn.x, y: options.spawn.y ?? '', z: options.spawn.z, ...edits.spawn };
  const moved = spawn.x !== options.spawn.x || spawn.y !== (options.spawn.y ?? '') || spawn.z !== options.spawn.z;
  const isNumber = (value: string | number) => typeof value === 'number';
  const invalid = moved && !(isNumber(spawn.x) && isNumber(spawn.z) && (spawn.y === '' || isNumber(spawn.y)));
  const gameMode = edits.gameMode ?? options.gameMode;
  const hardcore = edits.hardcore ?? options.hardcore;
  const difficulty = edits.difficulty ?? options.difficulty;
  const cheats = edits.cheats ?? options.cheats;
  // Edits of rules that need cheats don't count while cheats are off.
  const editedRules = Object.entries(edits.rules).filter(([rule]) => cheats === true || !CHEAT_RULES.has(rule));
  const rules = editedRules.filter(([rule, value]) => options.rules?.[rule] !== value);

  const changes: WorldOptionsInput = {};
  if (experiments.length) changes.experiments = Object.fromEntries(experiments.map((e) => [e.id, !e.on]));
  if (rules.length) changes.rules = Object.fromEntries(rules);
  if (moved) changes.spawn = { x: Number(spawn.x), y: spawn.y === '' ? null : Number(spawn.y), z: Number(spawn.z) };
  if (edits.gameMode && gameMode !== options.gameMode) changes.gameMode = edits.gameMode;
  if (hardcore !== options.hardcore) changes.hardcore = hardcore;
  if (edits.difficulty && difficulty !== options.difficulty) changes.difficulty = edits.difficulty;
  if (cheats !== null && cheats !== options.cheats) changes.cheats = cheats;

  const general = (['gameMode', 'spawn', 'hardcore', 'difficulty'] as const).filter((key) => changes[key] !== undefined).length;
  const cheatRules = rules.filter(([rule]) => CHEAT_RULES.has(rule)).length;
  const cheatEdits = cheatRules + (changes.cheats === undefined ? 0 : 1);
  const counts: Record<WorldTab, number> = { general, rules: rules.length - cheatRules, cheats: cheatEdits, addons: 0, features: 0, experiments: experiments.length };
  const count = Object.values(counts).reduce((sum, n) => sum + n, 0);
  /** These are in level.dat, which can't be changed under a running server. The others apply at once. */
  const inFile = Boolean(changes.experiments || changes.spawn || changes.gameMode || changes.hardcore !== undefined || (changes.rules && !options.inUse));

  useBlocker({ shouldBlockFn: ({ current, next }) => count > 0 && current.pathname !== next.pathname && !window.confirm(t('settings.leave')), enableBeforeUnload: () => count > 0 });

  const submit = () => {
    if (changes.gameMode === 'creative' && !ask(t('options.confirmCreative'))) return;
    if (changes.cheats && !ask(t('quick.confirmCheats'))) return;
    if (inFile && options.inUse && !ask(t('options.confirm', { name: world }), restartNote(server))) return;
    save.mutate({ world, ...changes }, { onSuccess: () => { setEdits(NO_EDITS); notifyOk(t('options.saved', { name: world })); } });
  };
  const rulesForm = (needCheats: boolean) =>
    options.rules ? (
      <Rules
        rules={Object.fromEntries(Object.entries({ ...options.rules, ...Object.fromEntries(editedRules) }).flatMap(([rule, value]) => (CHEAT_RULES.has(rule) === needCheats ? [[rule, String(value)]] : [])))}
        busy={save.isPending || (needCheats && cheats !== true)}
        onChange={(rule, value) => edit({ rules: { ...edits.rules, [rule]: value === 'true' ? true : value === 'false' ? false : Number(value) } })}
      />
    ) : (
      <Text size="sm" c="dimmed">{t('options.noRules')}</Text>
    );

  return (
    <Tabs value={tab} onChange={(next) => setTab(next as WorldTab)}>
      <Stack>
        <Tabs.List>
          {WORLD_TABS.map((id) => (
            <Tabs.Tab
              key={id}
              value={id}
              rightSection={counts[id] > 0 && <Badge size="sm" circle color={id === 'general' && invalid ? 'red' : 'orange'} aria-label={t('settings.unsaved', { count: counts[id] })}>{counts[id]}</Badge>}
            >
              {t(`options.tabs.${id}`)}
            </Tabs.Tab>
          ))}
        </Tabs.List>

        <Tabs.Panel value="general">
          <Card withBorder>
            <Stack gap="lg">
              {options.version && <Text size="sm" c="dimmed">{t('options.version', { version: options.version })}</Text>}
              {options.seed && <Seed seed={options.seed} spawn={options.spawn} />}
              <div>
                <Text size="sm" fw={500}>{t('options.gameMode')}</Text>
                <Text size="xs" c="dimmed" mb={4}>{t('options.gameModeHint')}</Text>
                <SegmentedControl
                  aria-label={t('options.gameMode')}
                  data={GAME_MODES.map((mode) => ({ value: mode, label: t(`worlds.modes.${mode}`) }))}
                  value={gameMode ?? ''}
                  onChange={(value) => edit({ gameMode: value as Edits['gameMode'] })}
                />
                {options.forcedGameMode && <Text size="xs" c="orange" mt={4}>{t('options.gameModeForced', { mode: t(`worlds.modes.${options.forcedGameMode}`) })}</Text>}
              </div>
              <div>
                <Text size="sm" fw={500} mb={4}>{t('quick.difficulty')}</Text>
                <SegmentedControl aria-label={t('quick.difficulty')} data={[...DIFFICULTIES]} value={difficulty ?? ''} onChange={(value) => edit({ difficulty: value as Edits['difficulty'] })} />
                {difficulty === null && <Text size="xs" c="dimmed" mt={4}>{t('options.notSet')}</Text>}
              </div>
              <Switch label={t('options.hardcore')} description={t('options.hardcoreHint')} checked={hardcore} onChange={(e) => edit({ hardcore: e.currentTarget.checked })} />
              <div>
                <Text size="sm" fw={500}>{t('options.spawn')}</Text>
                <Text size="xs" c="dimmed" mb="xs">{t('options.spawnHint')}</Text>
                <Group gap="xs" grow maw={480}>
                  {(['x', 'y', 'z'] as const).map((axis) => (
                    <NumberInput
                      key={axis}
                      label={axis.toUpperCase()}
                      error={axis !== 'y' && !isNumber(spawn[axis])}
                      allowDecimal={false}
                      hideControls
                      min={axis === 'y' ? -64 : -30_000_000}
                      max={axis === 'y' ? 320 : 30_000_000}
                      value={spawn[axis]}
                      onChange={(value) => edit({ spawn: { ...edits.spawn, [axis]: value } })}
                    />
                  ))}
                </Group>
              </div>
            </Stack>
          </Card>
        </Tabs.Panel>

        <Tabs.Panel value="rules">
          <Card withBorder>{rulesForm(false)}</Card>
        </Tabs.Panel>

        <Tabs.Panel value="cheats">
          <Card withBorder>
            <Stack gap="lg">
              <div>
                <Text size="sm" fw={500}>{t('options.cheats')}</Text>
                <Text size="xs" c="dimmed" mb={4}>{t('options.cheatsHint')}</Text>
                <SegmentedControl
                  aria-label={t('options.cheats')}
                  data={[{ value: 'false', label: t('settings.off') }, { value: 'true', label: t('settings.on') }]}
                  value={cheats === null ? '' : String(cheats)}
                  onChange={(value) => edit({ cheats: value === 'true' })}
                />
                {cheats === null && <Text size="xs" c="dimmed" mt={4}>{t('options.notSet')}</Text>}
              </div>
              {rulesForm(true)}
            </Stack>
          </Card>
        </Tabs.Panel>

        <Tabs.Panel value="addons">
          {tab === 'addons' && <WorldAddons name={world} onExperiments={() => setTab('experiments')} />}
        </Tabs.Panel>

        <Tabs.Panel value="features">
          {tab === 'features' && <WorldFeatures name={world} />}
        </Tabs.Panel>

        <Tabs.Panel value="experiments">
          <Card withBorder>
            <Text size="sm" c="dimmed" mb="md">{t('options.experimentsHint')}</Text>
            <SimpleGrid cols={{ base: 1, xs: 2 }} spacing="md">
              {options.experiments.map(({ id, on }) => {
                // A world can have experiments this app does not know: shown with their own names.
                const known = i18n.exists(`options.names.${id}`);
                return (
                  <Switch
                    key={id}
                    size="sm"
                    label={known ? t(`options.names.${id}` as 'options.names.gametest') : id}
                    description={known ? t(`options.hints.${id}` as 'options.hints.gametest') : undefined}
                    checked={edits.experiments[id] ?? on}
                    onChange={(e) => edit({ experiments: { ...edits.experiments, [id]: e.currentTarget.checked } })}
                  />
                );
              })}
            </SimpleGrid>
          </Card>
        </Tabs.Panel>

        {count > 0 && (
          <SaveBar>
            <div>
              <Text size="sm">{t('settings.unsaved', { count })}</Text>
              {inFile && <Text size="xs" c="dimmed">{[t('options.backup'), options.inUse ? restartNote(server) : ''].filter(Boolean).join(' ')}</Text>}
            </div>
            <Group gap="xs">
              <Button variant="default" onClick={() => setEdits(NO_EDITS)}>{t('settings.discard')}</Button>
              <Button onClick={submit} disabled={invalid} loading={save.isPending}>{t('common.save')}</Button>
            </Group>
          </SaveBar>
        )}
      </Stack>
    </Tabs>
  );
}

function Seed({ seed, spawn }: { seed: string; spawn: WorldOptionsDto['spawn'] }) {
  const { t } = useTranslation();
  return (
    <Group align="flex-end" gap="xs">
      <TextInput label={t('options.seed')} value={seed} disabled style={{ flex: '1 1 200px' }} styles={{ input: { opacity: 1, color: 'var(--mantine-color-text)' } }} />
      <Tooltip label={t('options.copySeed')}>
        <ActionIcon variant="default" size="input-sm" aria-label={t('options.copySeed')} onClick={() => copyText(seed).then(() => notifyOk(t('options.seedCopied')), notifyError)}>
          <IconCopy size={16} />
        </ActionIcon>
      </Tooltip>
      <Button component="a" variant="default" href={seedMapUrl(seed, spawn)} target="_blank" rel="noopener noreferrer" leftSection={<IconMap2 size={16} />}>
        {t('options.seedMap')}
      </Button>
    </Group>
  );
}
