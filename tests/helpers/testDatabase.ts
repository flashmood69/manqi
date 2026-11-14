import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { createDb, type Db } from '../../src/server/db/connection.ts';

/**
 * PostgreSQL server used by integration tests (ARCHITECTURE §15).
 * Default: the local compose `postgres` service with the credentials from `.env.example`.
 */
export const TEST_DATABASE_URL =
  process.env.MANQI_TEST_DATABASE_URL ||
  'postgres://manqi:manqi-dev-password@localhost:5432/postgres';

/** Migrated once per test run by globalSetup.ts; copied for every test file. */
export const TEMPLATE_DATABASE = 'manqi_test_template';

/**
 * Idle-connection errors of test pools fail the run, except 57P01 ("terminating connection due
 * to administrator command"): `DROP DATABASE … WITH (FORCE)` sends it to a connection that the
 * pool is still closing, which is expected when a test database is dropped (CI run #3).
 */
function throwPoolError(err: Error): void {
  if ((err as { code?: unknown }).code === '57P01') return;
  throw err;
}

/** A Kysely instance on the test server's maintenance database. Call `db.destroy()`. */
export function createTestDb(): Db {
  return createDb({ databaseUrl: TEST_DATABASE_URL, onPoolError: throwPoolError });
}

/** The test server URL pointing at another database on it. */
export function databaseUrl(name: string): string {
  const url = new URL(TEST_DATABASE_URL);
  url.pathname = `/${name}`;
  return url.toString();
}

/** The test server URL with the password hidden, for error messages. */
export function describeTestServer(): string {
  const url = new URL(TEST_DATABASE_URL);
  if (url.password) url.password = '***';
  return url.toString();
}

export type FreshDatabase = {
  /** Connection URL of the new database. */
  url: string;
  db: Db;
  /** Closes `db` and drops the database. */
  drop: () => Promise<void>;
};

async function createDatabase(template: string | null): Promise<FreshDatabase> {
  const name = `manqi_test_${randomUUID().replaceAll('-', '')}`;
  const admin = createTestDb();
  await (template
    ? sql`create database ${sql.id(name)} template ${sql.id(template)}`
    : sql`create database ${sql.id(name)}`
  ).execute(admin);

  const url = databaseUrl(name);
  const db = createDb({ databaseUrl: url, onPoolError: throwPoolError });
  return {
    url,
    db,
    drop: async () => {
      await db.destroy();
      await sql`drop database if exists ${sql.id(name)} with (force)`.execute(admin);
      await admin.destroy();
    },
  };
}

/** An empty database `manqi_test_<random>`, e.g. to test migrations themselves. */
export function createFreshDatabase(): Promise<FreshDatabase> {
  return createDatabase(null);
}

/** A fully migrated database, copied from the template in milliseconds. */
export function createMigratedDatabase(): Promise<FreshDatabase> {
  return createDatabase(TEMPLATE_DATABASE);
}
