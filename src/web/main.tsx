// First: configures zod before any shared schema module is evaluated (CSP: no eval).
import './zod-config.ts';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, RouterProvider } from 'react-router';
import { listenForInstallPrompt } from './install/install.ts';
import { startLanguage } from './lib/language.ts';
import { serviceWorker } from './push/client.ts';
import { routes } from './router.tsx';
import './styles.css';

const root = document.getElementById('root');
if (!root) throw new Error('index.html has no #root element');

// Installable app (DECISIONS B-76): the service worker caches the app shell and handles push.
listenForInstallPrompt();
if ('serviceWorker' in navigator) {
  serviceWorker().catch(() => {
    // No worker (e.g. not a secure context): the app still works online.
  });
}

// The dictionary first, so no text appears in another language (B-114).
await startLanguage();

createRoot(root).render(
  <StrictMode>
    <RouterProvider router={createBrowserRouter(routes)} />
  </StrictMode>,
);
