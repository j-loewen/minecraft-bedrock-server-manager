import { createRootRoute, createRoute, createRouter, Outlet } from '@tanstack/react-router';
import { AppLayout } from './components/AppLayout';
import { AccountPage } from './pages/AccountPage';
import { ActivityPage } from './pages/ActivityPage';
import { AddonsPage } from './pages/AddonsPage';
import { AdminUsersPage } from './pages/AdminUsersPage';
import { LoginPage, RegisterPage } from './pages/AuthPages';
import { ConsolePage } from './pages/ConsolePage';
import { DashboardPage } from './pages/DashboardPage';
import { PlayersPage } from './pages/PlayersPage';
import { SettingsPage } from './pages/SettingsPage';
import { UpdatesPage } from './pages/UpdatesPage';
import { WORLD_TABS, WorldOptionsPage, type WorldTab } from './pages/WorldOptionsPage';
import { WorldsPage } from './pages/WorldsPage';

const rootRoute = createRootRoute({ component: Outlet });
const loginRoute = createRoute({ getParentRoute: () => rootRoute, path: '/login', component: LoginPage });
const registerRoute = createRoute({ getParentRoute: () => rootRoute, path: '/register', component: RegisterPage });

/** Everything below requires login (guarded in AppLayout). */
const appRoute = createRoute({ getParentRoute: () => rootRoute, id: 'app', component: AppLayout });
const dashboardRoute = createRoute({ getParentRoute: () => appRoute, path: '/', component: DashboardPage });
const consoleRoute = createRoute({ getParentRoute: () => appRoute, path: '/console', component: ConsolePage });
const playersRoute = createRoute({ getParentRoute: () => appRoute, path: '/players', component: PlayersPage });
const settingsRoute = createRoute({ getParentRoute: () => appRoute, path: '/settings', component: SettingsPage });
const worldsRoute = createRoute({ getParentRoute: () => appRoute, path: '/worlds', component: WorldsPage });
const worldOptionsRoute = createRoute({
  getParentRoute: () => appRoute, path: '/worlds/$name', component: WorldOptionsPage,
  validateSearch: ({ tab }: Record<string, unknown>): { tab?: WorldTab } => (WORLD_TABS.includes(tab as WorldTab) ? { tab: tab as WorldTab } : {}),
});
const addonsRoute = createRoute({ getParentRoute: () => appRoute, path: '/addons', component: AddonsPage });
const updatesRoute = createRoute({ getParentRoute: () => appRoute, path: '/updates', component: UpdatesPage });
const activityRoute = createRoute({ getParentRoute: () => appRoute, path: '/activity', component: ActivityPage });
const usersRoute = createRoute({ getParentRoute: () => appRoute, path: '/users', component: AdminUsersPage });
const accountRoute = createRoute({ getParentRoute: () => appRoute, path: '/account', component: AccountPage });

const routeTree = rootRoute.addChildren([
  loginRoute,
  registerRoute,
  appRoute.addChildren([dashboardRoute, playersRoute, worldsRoute, worldOptionsRoute, addonsRoute, settingsRoute, consoleRoute, updatesRoute, usersRoute, activityRoute, accountRoute]),
]);

export const router = createRouter({ routeTree, defaultPreload: 'intent' });

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
