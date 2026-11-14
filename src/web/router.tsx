import type { RouteObject } from 'react-router';
import { AppShell } from './components/AppShell.tsx';
import { ALL_SECTIONS } from './navigation.ts';
import { NotFoundPage, PlaceholderPage } from './pages.tsx';

export const routes: RouteObject[] = [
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
