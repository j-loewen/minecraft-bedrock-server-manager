import { useEffect, useState } from 'react';
import { Link, Navigate, Outlet, useNavigate, useRouterState } from '@tanstack/react-router';
import { AppShell, Avatar, Badge, Burger, Button, Center, Group, Loader, Menu, NavLink, Stack, Text, Title, Tooltip, UnstyledButton } from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import { IconAdjustments, IconChevronDown, IconCloudOff, IconDownload, IconHistory, IconLayoutDashboard, IconLogout, IconPuzzle, IconTerminal2, IconUserCircle, IconUsers, IconUsersGroup, IconWorld } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { useCan, useLogout, useMe } from '../auth';
import { useLiveUpdates, type LiveStatus } from '../live';
import { Logo } from './Logo';
import { StateBadge } from './StateBadge';
import { ThemeToggle } from './ThemeControls';

export function AppLayout() {
  const { t } = useTranslation();
  const { data: me, isPending, isError, refetch, isFetching } = useMe();
  const can = useCan();
  const logout = useLogout();
  const navigate = useNavigate();
  const [opened, { toggle, close }] = useDisclosure();
  const pathname = useRouterState({ select: (st) => st.location.pathname });
  const live = useLiveUpdates(Boolean(me));

  if (isPending) return <Center mih="100dvh"><Loader /></Center>;
  // Network error (offline, server down): not a reason to send the user to the sign-in page.
  if (isError && !me) {
    return (
      <Center mih="100dvh" p="md">
        <Stack align="center" gap="sm" maw={360} ta="center">
          <IconCloudOff size={40} stroke={1.5} color="var(--mantine-color-dimmed)" />
          <Title order={3}>{t('layout.offlineTitle')}</Title>
          <Text c="dimmed" size="sm">{t('layout.offlineText')}</Text>
          <Button variant="light" loading={isFetching} onClick={() => void refetch()}>{t('common.tryAgain')}</Button>
        </Stack>
      </Center>
    );
  }
  if (!me) return <Navigate to="/login" />;

  const links = [
    { to: '/', label: t('nav.dashboard'), icon: IconLayoutDashboard, show: true },
    { to: '/players', label: t('nav.players'), icon: IconUsersGroup, show: can('players') },
    { to: '/worlds', label: t('nav.worlds'), icon: IconWorld, show: can('worlds') },
    { to: '/addons', label: t('nav.addons'), icon: IconPuzzle, show: can('worlds') },
    { to: '/settings', label: t('nav.settings'), icon: IconAdjustments, show: can('settings') },
    { to: '/console', label: t('nav.console'), icon: IconTerminal2, show: can('console') },
    { to: '/updates', label: t('nav.updates'), icon: IconDownload, show: can('updates') },
    { to: '/users', label: t('nav.users'), icon: IconUsers, show: me.role === 'admin' },
    { to: '/activity', label: t('nav.activity'), icon: IconHistory, show: me.role === 'admin' },
  ] as const;

  return (
    <AppShell
      header={{ height: 56 }}
      navbar={{ width: 230, breakpoint: 'sm', collapsed: { mobile: !opened } }}
      withBorder={false}
      padding={0}
      classNames={{ root: 'app-frame', header: 'app-chrome', navbar: 'app-navbar', main: 'app-main' }}
    >
      <AppShell.Header>
        <Group h="100%" px="md" justify="space-between" wrap="nowrap">
          <Group gap="xs" wrap="nowrap">
            <Burger opened={opened} onClick={toggle} hiddenFrom="sm" size="sm" aria-label={t('layout.toggleSidebar')} />
            <UnstyledButton component={Link} to="/" onClick={close}>
              <Logo height={26} />
            </UnstyledButton>
          </Group>
          <Group gap="xs" wrap="nowrap">
            <LiveIndicator status={live} />
            <Group visibleFrom="xs"><StateBadge /></Group>
            <ThemeToggle />
            <Menu position="bottom-end" width={200}>
              <Menu.Target>
                <UnstyledButton aria-label={t('layout.userMenu')}>
                  <Group gap={6} wrap="nowrap">
                    <Avatar size={30} radius="xl" color="initials" name={me.displayName} />
                    <Text size="sm" fw={500} visibleFrom="sm">{me.displayName}</Text>
                    <IconChevronDown size={14} />
                  </Group>
                </UnstyledButton>
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Label>@{me.username}</Menu.Label>
                <Menu.Item component={Link} to="/account" leftSection={<IconUserCircle size={16} />}>{t('nav.account')}</Menu.Item>
                <Menu.Divider />
                <Menu.Item color="red" leftSection={<IconLogout size={16} />} onClick={() => logout.mutate(undefined, { onSuccess: () => void navigate({ to: '/login' }) })}>
                  {t('layout.signOut')}
                </Menu.Item>
              </Menu.Dropdown>
            </Menu>
          </Group>
        </Group>
      </AppShell.Header>

      <AppShell.Navbar>
        <div className="app-panel app-sidebar">
          {links.filter((l) => l.show).map(({ to, label, icon: Icon }) => (
            <NavLink key={to} component={Link} to={to} label={label} leftSection={<Icon size={18} />} active={pathname === to || (to !== '/' && pathname.startsWith(`${to}/`))} onClick={close} />
          ))}
        </div>
      </AppShell.Navbar>

      <AppShell.Main>
        <div className="app-panel app-content">
          <Outlet />
        </div>
      </AppShell.Main>
    </AppShell>
  );
}

/** Shown only when live updates have been unavailable for a while (brief reconnects stay silent). */
function LiveIndicator({ status }: { status: LiveStatus }) {
  const { t } = useTranslation();
  const [show, setShow] = useState(false);
  useEffect(() => {
    if (status === 'live') return setShow(false);
    const timer = setTimeout(() => setShow(true), 8_000);
    return () => clearTimeout(timer);
  }, [status]);
  if (!show) return null;
  return (
    <Tooltip label={t('layout.livePausedHint')} multiline w={260}>
      <Badge color="orange" variant="light" leftSection={<IconCloudOff size={13} />}>{t('layout.livePaused')}</Badge>
    </Tooltip>
  );
}
