// Playwright "setup" project (runs before the browser projects): creates the e2e users in the
// `manqi_e2e` database and saves a signed-in session that the other tests reuse
// (playwright.config.ts → storageState). Users are inserted directly, like the integration
// test factories: the API under test is login, not user creation.

import { expect, test as setup } from '@playwright/test';
import { createDb } from '../../src/server/db/connection.ts';
import { hashPassword } from '../../src/server/modules/auth/service.ts';
import { newId } from '../../src/shared/ids.ts';
import { databaseUrl } from '../helpers/testDatabase.ts';
import {
  E2E_ADMIN,
  E2E_PASSWORD,
  E2E_PROJECT_TECHNICIANS,
  E2E_PROJECT_USERS,
  STORAGE_STATE,
} from './users.ts';

setup('create e2e users and sign in', async ({ request }) => {
  const db = createDb({ databaseUrl: databaseUrl('manqi_e2e'), onPoolError: () => undefined });
  try {
    const passwordHash = await hashPassword(E2E_PASSWORD);
    const now = new Date();
    for (const user of [E2E_ADMIN, ...E2E_PROJECT_USERS, ...E2E_PROJECT_TECHNICIANS]) {
      // Upsert: with `reuseExistingServer` the database survives between local runs.
      await db
        .insertInto('users')
        .values({
          id: newId(),
          email: user.email,
          name: user.name,
          role: user.role,
          password_hash: passwordHash,
          created_at: now,
          updated_at: now,
        })
        .onConflict((oc) =>
          oc
            .column('email')
            .doUpdateSet({ password_hash: passwordHash, role: user.role, disabled_at: null }),
        )
        .execute();
    }
  } finally {
    await db.destroy();
  }

  const res = await request.post('/api/v1/auth/login', {
    data: { email: E2E_ADMIN.email, password: E2E_PASSWORD },
  });
  expect(res.status()).toBe(200);
  await request.storageState({ path: STORAGE_STATE });
});
