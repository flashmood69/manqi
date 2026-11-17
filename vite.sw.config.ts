// Builds the service worker (src/web/sw.ts) into dist/web/sw.js, next to the SPA that
// `vite build` puts there (DECISIONS B-68). A separate build because a service worker must be
// one classic script at a fixed, unhashed address whose scope is the whole app. Runs after the
// SPA build (`npm run build:web`), so it must not empty the folder.
//
// It also writes the app-shell list into the worker (DECISIONS B-69 option b, B-76): the files
// of dist/web to cache and a version made from their contents, so every release changes sw.js
// and browsers install the new worker and cache.

import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vite';
import { shellFiles } from './src/web/sw-cache.ts';

const outDir = 'dist/web';

function builtFiles(): string[] {
  return readdirSync(outDir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(outDir, path.join(entry.parentPath, entry.name)))
    .map((p) => p.split(path.sep).join('/'));
}

function shellVersion(files: readonly string[]): string {
  const hash = createHash('sha256');
  for (const file of files) {
    hash.update(file);
    hash.update(readFileSync(path.join(outDir, file)));
  }
  return hash.digest('hex').slice(0, 16);
}

export default defineConfig(({ command }) => {
  // `vite build` only: the SPA must already be in dist/web.
  const files = command === 'build' ? shellFiles(builtFiles()) : [];
  if (command === 'build' && !files.includes('/index.html')) {
    throw new Error('dist/web/index.html is missing: build the SPA first (npm run build:web)');
  }
  return {
    publicDir: false,
    define: {
      'import.meta.env.MANQI_SHELL_FILES': JSON.stringify(files),
      'import.meta.env.MANQI_SHELL_VERSION': JSON.stringify(
        shellVersion(files.map((f) => f.slice(1))),
      ),
    },
    build: {
      outDir,
      emptyOutDir: false,
      assetsInlineLimit: 0,
      lib: {
        entry: 'src/web/sw.ts',
        formats: ['iife'],
        name: 'manqiServiceWorker',
        fileName: () => 'sw.js',
      },
    },
  };
});
