import { defineConfig, devices } from '@playwright/test';

// End-to-end tests (ARCHITECTURE §15): the real server and SPA on PostgreSQL, in desktop
// Chromium, Chromium at phone size, and WebKit at phone size. `npm run test:e2e` builds the SPA and starts ManQI on
// a fresh `manqi_e2e` database (scripts/e2e-server.ts); PostgreSQL must be running.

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
    { name: 'desktop-chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile-chromium', use: { ...devices['Pixel 7'] } },
    // Playwright's WebKit build for Windows needs system libraries (psl-5.dll) that are not
    // normally installed, so iPhone/Safari runs in CI (Linux) and on Linux/macOS machines.
    ...(process.platform !== 'win32' || process.env.CI
      ? [{ name: 'mobile-webkit', use: { ...devices['iPhone 15'] } }]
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
