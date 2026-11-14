import { defineConfig } from 'vitest/config';

// Vite builds the SPA into dist/web (added with the web skeleton).
// The `test` section configures Vitest for unit and integration tests (ARCHITECTURE §15).
export default defineConfig({
  test: {
    // Temporary: no tests exist yet. Remove once the first unit and integration tests land.
    passWithNoTests: true,
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          include: ['src/**/*.test.{ts,tsx}'],
          environment: 'node',
        },
      },
      {
        extends: true,
        test: {
          name: 'integration',
          include: ['tests/integration/**/*.test.ts'],
          environment: 'node',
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
