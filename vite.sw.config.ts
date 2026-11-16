// Builds the service worker (src/web/sw.ts) into dist/web/sw.js, next to the SPA that
// `vite build` puts there (DECISIONS B-68). A separate build because a service worker must be
// one classic script at a fixed, unhashed address whose scope is the whole app. Runs after the
// SPA build (`npm run build:web`), so it must not empty the folder.

import { defineConfig } from 'vite';

export default defineConfig({
  publicDir: false,
  build: {
    outDir: 'dist/web',
    emptyOutDir: false,
    assetsInlineLimit: 0,
    lib: {
      entry: 'src/web/sw.ts',
      formats: ['iife'],
      name: 'manqiServiceWorker',
      fileName: () => 'sw.js',
    },
  },
});
