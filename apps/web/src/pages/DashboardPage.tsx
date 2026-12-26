import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { ActionIcon, Alert, Anchor, Button, Card, Checkbox, Code, Group, Loader, Progress, Radio, SimpleGrid, Stack, Text, TextInput, ThemeIcon, Title, Tooltip } from '@mantine/core';
import { IconAlertCircle, IconAlertTriangle, IconCheck, IconDownload, IconPlayerPlay, IconPlayerStop, IconQuestionMark, IconRefresh, IconX } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import type { ConnectionCheck, ServerStatus } from '@bedrock/shared';
import { translateError } from '../api';
import { useCan } from '../auth';
import { confirmPlayers, RestartNotice } from '../components/RestartNotice';
import { RestartScheduleCard } from '../components/RestartScheduleCard';
import { StateBadge } from '../components/StateBadge';
import { useConnection, useServer, useServerAction, useSetup, useUpdates } from '../data';
import { clockTime, duration } from '../lib/format';

export function DashboardPage() {
  const { t } = useTranslation();
  const { data: server } = useServer();
  if (!server) return <Loader />;
  return (
    <Stack maw={1000}>
      <Title order={2}>{server.serverName || t('nav.dashboard')}</Title>
      {server.error && (
        <Alert color="red" icon={<IconAlertCircle size={18} />} title={t(server.state === 'not_installed' ? 'dashboard.installFailed' : 'dashboard.problem')}>
          {translateError(server.error)}
          {server.state === 'crashed' && ` ${server.restartAt ? t('dashboard.restartAt', { time: clockTime(server.restartAt) }) : t('dashboard.gaveUp')}`}
        </Alert>
      )}
      <RestartNotice />
      <UpdateNotice />
      {server.state === 'not_installed' ? <Setup server={server} /> : server.state === 'installing' ? <Installing server={server} /> : <Overview server={server} />}
    </Stack>
  );
}

/** Players' games update themselves, and can't join an older server then. */
function UpdateNotice() {
  const { t } = useTranslation();
  const { data } = useUpdates();
  if (!data?.available || data.task) return null;
  return (
    <Alert color="blue" icon={<IconDownload size={18} />} title={t('updates.available', { version: data.latest })}>
      <Anchor component={Link} to="/updates" size="sm">{t('updates.open')}</Anchor>
    </Alert>
  );
}

const EULA_URL = 'https://www.minecraft.net/eula';

function Setup({ server }: { server: ServerStatus }) {
  const { t } = useTranslation();
  const can = useCan();
  const setup = useSetup();
  const [serverName, setServerName] = useState('Minecraft');
  const [access, setAccess] = useState('open');
  const [eula, setEula] = useState(false);
  if (!can('settings') || !can('updates')) return <Text c="dimmed">{t('setup.askAdmin')}</Text>;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setup.mutate({ serverName, allowList: access === 'list', acceptEula: eula });
  };
  return (
    <Card withBorder maw={560} component="form" onSubmit={submit}>
      <Stack>
        <div>
          <Title order={3} size="h4">{t('setup.title')}</Title>
          <Text size="sm" c="dimmed">{t('setup.hint')}</Text>
        </div>
        <TextInput label={t('setup.name')} description={t('setup.nameHint')} required maxLength={64} value={serverName} onChange={(e) => setServerName(e.currentTarget.value)} />
        <Radio.Group label={t('setup.access')} value={access} onChange={setAccess}>
          <Stack gap="xs" mt="xs">
            <Radio value="open" label={t('setup.accessOpen')} description={t('setup.accessOpenHint')} />
            <Radio value="list" label={t('setup.accessList')} description={t('setup.accessListHint')} />
          </Stack>
        </Radio.Group>
        {!server.eulaAccepted && (
          <Checkbox
            required
            checked={eula}
            onChange={(e) => setEula(e.currentTarget.checked)}
            label={
              <>
                {t('setup.eula')}{' '}
                <Anchor href={EULA_URL} target="_blank" rel="noopener noreferrer" size="sm">{t('setup.eulaLink')}</Anchor>
              </>
            }
          />
        )}
        <Group justify="flex-end">
          <Button type="submit" loading={setup.isPending}>{t('setup.install')}</Button>
        </Group>
      </Stack>
    </Card>
  );
}

function Installing({ server }: { server: ServerStatus }) {
  const { t } = useTranslation();
  const percent = server.progress === null ? null : Math.round(server.progress * 100);
  return (
    <Card withBorder maw={560}>
      <Text mb="xs">{percent === null ? t('setup.preparing') : t('setup.downloading', { percent })}</Text>
      <Progress value={percent ?? 100} animated striped={percent === null} aria-label={t('state.installing')} />
    </Card>
  );
}

/** Shows time going by. */
function Uptime({ since }: { since: string }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return <>{duration(Math.max(now, Date.now()) - new Date(since).getTime())}</>;
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Group justify="space-between" gap="md" wrap="nowrap">
      <Text size="sm" c="dimmed">{label}</Text>
      <Text size="sm" ta="right" style={{ overflowWrap: 'anywhere' }}>{children}</Text>
    </Group>
  );
}

function Overview({ server }: { server: ServerStatus }) {
  const { t } = useTranslation();
  const can = useCan();
  const action = useServerAction();
  const off = server.state === 'stopped' || server.state === 'crashed';
  const up = server.state === 'running' || server.state === 'starting';
  /** Players would be thrown out. */
  const confirmed = () => confirmPlayers(server);
  return (
    <>
      <SimpleGrid cols={{ base: 1, md: 2 }}>
        <Card withBorder>
          <Group justify="space-between" mb="md">
            <Title order={3} size="h4">{t('dashboard.server')}</Title>
            <StateBadge size="lg" />
          </Group>
          <Stack gap={6}>
            <Fact label={t('dashboard.version')}>{server.version}</Fact>
            <Fact label={t('dashboard.world')}>{server.worldName}</Fact>
            {server.startedAt && <Fact label={t('dashboard.uptime')}><Uptime since={server.startedAt} /></Fact>}
          </Stack>
          {can('power') && (
            <Group mt="lg" gap="xs">
              {!up && (
                <Button leftSection={<IconPlayerPlay size={16} />} disabled={!off} loading={action.isPending} onClick={() => action.mutate('start')}>
                  {t('dashboard.start')}
                </Button>
              )}
              {(up || server.restartAt) && (
                <Button variant="default" leftSection={<IconPlayerStop size={16} />} loading={action.isPending} onClick={() => confirmed() && action.mutate('stop')}>
                  {t(server.restartAt ? 'dashboard.stayOff' : 'dashboard.stop')}
                </Button>
              )}
              {up && (
                <Button variant="default" leftSection={<IconRefresh size={16} />} loading={action.isPending} onClick={() => confirmed() && action.mutate('restart')}>
                  {t('dashboard.restart')}
                </Button>
              )}
            </Group>
          )}
        </Card>
        <Card withBorder>
          <Group justify="space-between" mb="md">
            <Title order={3} size="h4">{t('dashboard.players')}</Title>
            <Text c="dimmed">{server.players.length} / {server.maxPlayers}</Text>
          </Group>
          {server.players.length === 0 ? (
            <Text size="sm" c="dimmed">{t('dashboard.nobody')}</Text>
          ) : (
            <Stack gap={6}>
              {server.players.map((p) => (
                <Group key={p.xuid || p.name} justify="space-between">
                  <Text size="sm" fw={500}>{p.name}</Text>
                  <Text size="sm" c="dimmed">{t('dashboard.since', { time: clockTime(p.since) })}</Text>
                </Group>
              ))}
            </Stack>
          )}
        </Card>
      </SimpleGrid>
      <RestartScheduleCard />
      <Connection />
    </>
  );
}

const CHECK_ICON: Record<ConnectionCheck['status'], { color: string; icon: typeof IconCheck }> = {
  ok: { color: 'green', icon: IconCheck },
  warn: { color: 'orange', icon: IconAlertTriangle },
  error: { color: 'red', icon: IconX },
  unknown: { color: 'gray', icon: IconQuestionMark },
};

function Connection() {
  const { t } = useTranslation();
  const report = useConnection(true);
  if (!report.data) return null;
  const { addresses, port, checks } = report.data;
  return (
    <Card withBorder>
      <Group justify="space-between" mb="xs">
        <Title order={3} size="h4">{t('connection.title')}</Title>
        <Tooltip label={t('connection.again')}>
          <ActionIcon variant="default" aria-label={t('connection.again')} loading={report.isFetching} onClick={() => void report.refetch()}>
            <IconRefresh size={16} />
          </ActionIcon>
        </Tooltip>
      </Group>
      <Text size="sm" mb="md">
        {t('connection.lan')}{' '}
        {addresses.length > 0 && t('connection.address')}{' '}
        {addresses.flatMap((a) => [<Code key={a}>{a}</Code>, ' '])}
        {addresses.length > 0 && t('connection.port', { port })}
      </Text>
      <Stack gap="xs">
        {checks.map((check) => {
          const { color, icon: Icon } = CHECK_ICON[check.status];
          return (
            <Group key={check.id} gap="sm" wrap="nowrap" align="flex-start">
              <ThemeIcon size="sm" radius="xl" variant="light" color={color}><Icon size={13} /></ThemeIcon>
              <Text size="sm">{t(`checks.${check.id}.${check.result}`, check.params ?? {})}</Text>
            </Group>
          );
        })}
      </Stack>
      <Text size="xs" c="dimmed" mt="md">{t('connection.firewall', { port })}</Text>
    </Card>
  );
}
