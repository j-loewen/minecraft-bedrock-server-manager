import '@mantine/core/styles.css';
import '@mantine/notifications/styles.css';
import './styles.css';
import './i18n';
import { StrictMode, useMemo } from 'react';
import { createRoot } from 'react-dom/client';
import { createTheme, MantineProvider, mergeThemeOverrides, PasswordInput, type CSSVariablesResolver } from '@mantine/core';
import { Notifications } from '@mantine/notifications';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { PrefsSync } from './components/ThemeControls';
import { router } from './router';

const theme = createTheme({
  primaryColor: 'grass',
  // Dark enough for white text on buttons.
  primaryShade: { light: 8, dark: 8 },
  defaultRadius: 'md',
  fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
  colors: {
    /** Accent colour: grass green, lightest to darkest. */
    grass: ['#f0f9ec', '#dff0d8', '#bfe1b0', '#9bd185', '#7dc461', '#69bb4a', '#57a83a', '#48902f', '#3a7626', '#2a581a'],
    /*
     * Dark mode surfaces. Mantine draws them from these shades: 7 the page and dialogs , 6 cards, inputs and default buttons, 5 their hover, 4 borders. 0–3 are text colours
     * (Mantine's own); 8–9 stay darker than the page.
     */
    dark: ['#c9c9c9', '#b8b8b8', '#828282', '#696969', '#2a2b2c', '#2a2b2c', '#191a1b', '#121314', '#0e0f10', '#0a0a0b'],
  },
});

/** The app's own colours (header and sidebar), per colour scheme. */
const cssVariablesResolver: CSSVariablesResolver = () => ({
  variables: {},
  // The app's frame (header, sidebar) is a step darker than the page in light mode, a step lighter in dark.
  light: {
    '--app-chrome': '#f5f5f5',
    '--app-chrome-hover': '#ebebeb',
  },
  dark: {
    '--app-chrome': 'var(--mantine-color-dark-6)',
    '--app-chrome-hover': 'var(--mantine-color-dark-5)',
  },
});

const queryClient = new QueryClient({
  defaultOptions: { queries: { refetchOnWindowFocus: false, retry: 1 } },
});

function App() {
  const { t } = useTranslation();
  // Texts that Mantine's components bring along.
  const localized = useMemo(
    () =>
      mergeThemeOverrides(theme, {
        components: {
          PasswordInput: PasswordInput.extend({
            defaultProps: { visibilityToggleButtonProps: { 'aria-label': t('common.togglePassword') } },
          }),
        },
      }),
    [t],
  );
  return (
    <MantineProvider theme={localized} cssVariablesResolver={cssVariablesResolver} defaultColorScheme="auto">
      <QueryClientProvider client={queryClient}>
        <Notifications position="bottom-right" />
        <PrefsSync />
        <RouterProvider router={router} />
      </QueryClientProvider>
    </MantineProvider>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
