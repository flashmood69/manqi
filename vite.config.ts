import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// The SPA is built into dist/web and served by the ManQI server (ARCHITECTURE §3.4).
// In development (`npm run dev`) Vite serves it on :5173 and forwards API calls to the server.
const serverPort = process.env.MANQI_PORT || '3000';

export default defineConfig({
  plugins: [react(), tailwindcss()],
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
        },
      },
    ],
    coverage: {
      provider: 'v8',
      include: ['src/shared/**'],
      exclude: ['src/**/*.test.{ts,tsx}'],
      thresholds: {
        'src/shared/domain/**': {
          lines: 100,
          branches: 100,
          functions: 100,
          statements: 100,
        },
      },
    },
  },
});
