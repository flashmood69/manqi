// Vitest global setup for the integration tests (ARCHITECTURE §15): runs once per test run,
// before any test file. Rebuilds the migrated template database that every test file copies.

import { sql } from 'kysely';
import { createDb } from '../../src/server/db/connection.ts';
import { migrateToLatest } from '../../src/server/db/migrate.ts';
import {
  createTestDb,
  databaseUrl,
  describeTestServer,
  TEMPLATE_DATABASE,
} from './testDatabase.ts';

export default async function setup(): Promise<void> {
  const admin = createTestDb();
  try {
    try {
      await sql`select 1`.execute(admin);
    } catch (err) {
      throw new Error(
        `PostgreSQL is not reachable at ${describeTestServer()} — start it with \`docker compose up -d postgres\` or set MANQI_TEST_DATABASE_URL.`,
        { cause: err },
      );
    }

    await sql`drop database if exists ${sql.id(TEMPLATE_DATABASE)} with (force)`.execute(admin);
    await sql`create database ${sql.id(TEMPLATE_DATABASE)}`.execute(admin);

    const template = createDb({
      databaseUrl: databaseUrl(TEMPLATE_DATABASE),
      onPoolError: (err) => {
        throw err;
      },
    });
    try {
      await migrateToLatest(template);
    } finally {
      // CREATE DATABASE … TEMPLATE needs a template without open connections.
      await template.destroy();
    }
  } finally {
    await admin.destroy();
  }
}
