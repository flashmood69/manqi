import type { RouteObject } from 'react-router';
import { AppShell } from './components/AppShell.tsx';
import { LoginPage } from './LoginPage.tsx';
import { ALL_SECTIONS } from './navigation.ts';
import { NotFoundPage, PlaceholderPage } from './pages.tsx';
import { SetupPage } from './SetupPage.tsx';
import { RequireSession } from './session.tsx';

export const routes: RouteObject[] = [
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
        element: <PlaceholderPage section={section} />,
      })),
      { path: '*', element: <NotFoundPage /> },
    ],
  },
];
