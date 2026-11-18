import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

/**
 * In development, serves the service worker at /sw.js from src/web/sw.ts as an ES module
 * (registered with `type: 'module'`, which Chromium and Safari support). The production build
 * makes a classic script instead (vite.sw.config.ts, DECISIONS B-68).
 */
function serviceWorkerInDev(): Plugin {
  return {
    name: 'manqi-service-worker-dev',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/sw.js', async (_req, res) => {
        const result = await server.transformRequest('/src/web/sw.ts');
        res.setHeader('content-type', 'text/javascript');
        res.setHeader('cache-control', 'no-cache');
        res.end(result?.code ?? '');
      });
    },
  };
}

// The SPA is built into dist/web and served by the ManQI server (ARCHITECTURE §3.4).
// In development (`npm run dev`) Vite serves it on :5173 and forwards API calls to the server.
const serverPort = process.env.MANQI_PORT || '3000';

export default defineConfig({
  plugins: [react(), tailwindcss(), serviceWorkerInDev()],
  build: {
    outDir: 'dist/web',
    emptyOutDir: true,
    // Never inline assets as data: URIs; the Content-Security-Policy only allows 'self'.
    assetsInlineLimit: 0,
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': `http://localhost:${serverPort}`,
      '/health': `http://localhost:${serverPort}`,
    },
  },
  // `test` configures Vitest for unit and integration tests (ARCHITECTURE §15).
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          include: ['src/**/*.test.{ts,tsx}'],
          // Component tests opt into jsdom with a `// @vitest-environment jsdom` comment.
          environment: 'node',
        },
      },
      {
        extends: true,
        test: {
          name: 'integration',
          include: ['tests/integration/**/*.test.ts'],
          environment: 'node',
          // Rebuilds the migrated template database once per run.
          globalSetup: ['tests/helpers/globalSetup.ts'],
          // Some tests create and drop a database of their own; under the load of parallel test
          // files (Docker Desktop on Windows) that can take longer than the 5 s default.
          testTimeout: 30_000,
        },
      },
    ],
    coverage: {
      provider: 'v8',
      // src/shared, plus the QR label token, which needs node:crypto (DECISIONS B-28), and the
      // pure rules of the offline store: outbox, local apply, summaries, indicator,
      // device ownership (B-82, B-83, B-85, B-86).
      include: [
        'src/shared/**',
        'src/server/qr/token.ts',
        'src/web/offline/outbox-rules.ts',
        'src/web/offline/overlay.ts',
        'src/web/offline/op-summary.ts',
        'src/web/offline/indicator.ts',
        'src/web/offline/device-rules.ts',
      ],
      exclude: ['src/**/*.test.{ts,tsx}'],
      thresholds: {
        'src/shared/domain/**': {
          lines: 100,
          branches: 100,
          functions: 100,
          statements: 100,
        },
        'src/web/offline/op-summary.ts': {
          lines: 100,
          branches: 100,
          functions: 100,
          statements: 100,
        },
        'src/web/offline/device-rules.ts': {
          lines: 100,
          branches: 100,
          functions: 100,
          statements: 100,
        },
        'src/web/offline/indicator.ts': {
          lines: 100,
          branches: 100,
          functions: 100,
          statements: 100,
        },
        'src/web/offline/overlay.ts': {
          lines: 100,
          branches: 100,
          functions: 100,
          statements: 100,
        },
        'src/web/offline/outbox-rules.ts': {
          lines: 100,
          branches: 100,
          functions: 100,
          statements: 100,
        },
        'src/server/qr/token.ts': {
          lines: 100,
          branches: 100,
          functions: 100,
          statements: 100,
        },
      },
    },
  },
});
