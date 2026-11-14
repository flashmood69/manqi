import { createDb, type Db } from '../../src/server/db/connection.ts';

/**
 * PostgreSQL server used by integration tests (ARCHITECTURE §15).
 * Default: the local compose `postgres` service with the credentials from `.env.example`.
 */
export const TEST_DATABASE_URL =
  process.env.MANQI_TEST_DATABASE_URL ||
  'postgres://manqi:manqi-dev-password@localhost:5432/postgres';

/** A Kysely instance on the test server. Call `db.destroy()` in `afterAll`. */
export function createTestDb(): Db {
  return createDb({
    databaseUrl: TEST_DATABASE_URL,
    onPoolError: (err) => {
      throw err;
    },
  });
}
