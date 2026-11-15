import type { RouteObject } from 'react-router';
import { AppShell } from './components/AppShell.tsx';
import { ALL_SECTIONS } from './navigation.ts';
import { NotFoundPage, PlaceholderPage } from './pages.tsx';
import { SetupPage } from './SetupPage.tsx';

export const routes: RouteObject[] = [
  // First-run setup: no user and no navigation yet, so outside the app shell.
  { path: '/setup', element: <SetupPage /> },
  {
    element: <AppShell />,
    children: [
      ...ALL_SECTIONS.map((section) => ({
        path: section.path,
        element: <PlaceholderPage section={section} />,
      })),
      { path: '*', element: <NotFoundPage /> },
    ],
  },
];
