// Accounts of the e2e run (invented test data). Created by auth.setup.ts.

import path from 'node:path';

/** Password of every e2e account. */
export const E2E_PASSWORD = 'e2e-password-123';

/** The account whose saved session most tests start with. */
export const E2E_ADMIN = { email: 'e2e-admin@example.test', name: 'E2E Admin' };

/**
 * One account per browser project for the sign-in tests, so projects running in parallel never
 * share a login rate-limit bucket (IP + email).
 */
export const E2E_PROJECT_USERS = ['desktop-chromium', 'mobile-chromium', 'mobile-webkit'].map(
  (project) => ({ project, email: `e2e-${project}@example.test`, name: `E2E ${project}` }),
);

/** The signed-in browser state saved by the setup project (git-ignored). */
export const STORAGE_STATE = path.join(import.meta.dirname, '.auth', 'admin.json');
