import { defineConfig, devices } from '@playwright/test';
import { STORAGE_STATE } from './tests/e2e/users.ts';

// End-to-end tests (ARCHITECTURE §15): the real server and SPA on PostgreSQL, in desktop
// Chromium, Chromium at phone size, and WebKit at phone size. `npm run test:e2e` builds the SPA and starts ManQI on
// a fresh `manqi_e2e` database (scripts/e2e-server.ts); PostgreSQL must be running.
// The `setup` project creates the e2e users and saves a signed-in session (tests/e2e/auth.setup.ts)
// that every browser project starts with.

const PORT = 3210;

export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'setup', testMatch: /auth\.setup\.ts/ },
    {
      name: 'desktop-chromium',
      use: { ...devices['Desktop Chrome'], storageState: STORAGE_STATE },
      dependencies: ['setup'],
    },
    {
      name: 'mobile-chromium',
      use: { ...devices['Pixel 7'], storageState: STORAGE_STATE },
      dependencies: ['setup'],
    },
    // Playwright's WebKit build for Windows needs system libraries (psl-5.dll) that are not
    // normally installed, so iPhone/Safari runs in CI (Linux) and on Linux/macOS machines.
    ...(process.platform !== 'win32' || process.env.CI
      ? [
          {
            name: 'mobile-webkit',
            use: { ...devices['iPhone 15'], storageState: STORAGE_STATE },
            dependencies: ['setup'],
          },
        ]
      : []),
  ],
  webServer: {
    command: 'npm run build:web && node scripts/e2e-server.ts',
    url: `http://localhost:${PORT}/health/ready`,
    env: { MANQI_E2E_PORT: String(PORT) },
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
