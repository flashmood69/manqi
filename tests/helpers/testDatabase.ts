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

function throwPoolError(err: Error): never {
  throw err;
}

/** A Kysely instance on the test server. Call `db.destroy()` in `afterAll`. */
export function createTestDb(): Db {
  return createDb({ databaseUrl: TEST_DATABASE_URL, onPoolError: throwPoolError });
}

export type FreshDatabase = {
  /** Connection URL of the new, empty database. */
  url: string;
  db: Db;
  /** Closes `db` and drops the database. */
  drop: () => Promise<void>;
};

/** Creates an empty database `manqi_test_<random>` on the test server. */
export async function createFreshDatabase(): Promise<FreshDatabase> {
  const name = `manqi_test_${randomUUID().replaceAll('-', '')}`;
  const admin = createTestDb();
  await sql`create database ${sql.id(name)}`.execute(admin);

  const url = new URL(TEST_DATABASE_URL);
  url.pathname = `/${name}`;
  const db = createDb({ databaseUrl: url.toString(), onPoolError: throwPoolError });

  return {
    url: url.toString(),
    db,
    drop: async () => {
      await db.destroy();
      await sql`drop database if exists ${sql.id(name)} with (force)`.execute(admin);
      await admin.destroy();
    },
  };
}
