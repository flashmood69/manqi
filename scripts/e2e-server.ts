// Starts ManQI for the Playwright tests: recreates the `manqi_e2e` database on the test
// PostgreSQL server (MANQI_TEST_DATABASE_URL, default the local compose `postgres`) and runs
// the normal start-up (src/server/main.ts), which migrates it. Started by playwright.config.ts.

import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { sql } from 'kysely';
import { createTestDb, databaseUrl } from '../tests/helpers/testDatabase.ts';

const E2E_DATABASE = 'manqi_e2e';
const port = process.env.MANQI_E2E_PORT || '3210';

const admin = createTestDb();
try {
  await sql`drop database if exists ${sql.id(E2E_DATABASE)} with (force)`.execute(admin);
  await sql`create database ${sql.id(E2E_DATABASE)}`.execute(admin);
} finally {
  await admin.destroy();
}

// Fixed settings, so a developer's own MANQI_* variables cannot change the test server.
Object.assign(process.env, {
  MANQI_DATABASE_URL: databaseUrl(E2E_DATABASE),
  MANQI_PORT: port,
  MANQI_PUBLIC_URL: `http://localhost:${port}`,
  MANQI_DATA_DIR: await mkdtemp(path.join(os.tmpdir(), 'manqi-e2e-')),
  MANQI_MQTT_MODE: 'off',
  MANQI_AUTO_MIGRATE: 'true',
  MANQI_LOG_LEVEL: 'warn',
});

await import('../src/server/main.ts');
