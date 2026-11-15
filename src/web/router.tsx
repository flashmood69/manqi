import type { RouteObject } from 'react-router';
import { AdminPage } from './admin/AdminPage.tsx';
import { LookupsPage } from './admin/LookupsPage.tsx';
import { SitesPage } from './admin/SitesPage.tsx';
import { AppShell } from './components/AppShell.tsx';
import { LoginPage } from './LoginPage.tsx';
import { ALL_SECTIONS } from './navigation.ts';
import { Providers } from './Providers.tsx';
import { NotFoundPage, PlaceholderPage } from './pages.tsx';
import { SetupPage } from './SetupPage.tsx';
import { RequireSession } from './session.tsx';

/** Sections that have a real page; the others show a placeholder until their milestone. */
const PAGES: Record<string, RouteObject['element']> = { '/admin': <AdminPage /> };

export const routes: RouteObject[] = [
  {
    element: <Providers />,
    children: [
      // First-run setup: no user and no navigation yet, so outside the app shell.
      { path: '/setup', element: <SetupPage /> },
      { path: '/login', element: <LoginPage /> },
      {
        // Everything else needs a signed-in user.
        element: (
          <RequireSession>
            <AppShell />
          </RequireSession>
        ),
        children: [
          ...ALL_SECTIONS.map((section) => ({
            path: section.path,
            element: PAGES[section.path] ?? <PlaceholderPage section={section} />,
          })),
          { path: '/admin/sites', element: <SitesPage /> },
          { path: '/admin/lookups', element: <LookupsPage /> },
          { path: '*', element: <NotFoundPage /> },
        ],
      },
    ],
  },
];
