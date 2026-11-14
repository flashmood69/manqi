// PostgreSQL connection: one `pg` pool behind Kysely (ARCHITECTURE §6.1, §6.3).

import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import type { Database } from './schema.ts';

export type Db = Kysely<Database>;

export type DbOptions = {
  databaseUrl: string;
  /** Errors of idle pooled connections (e.g. the server restarted). Unhandled, they crash Node. */
  onPoolError: (err: Error) => void;
};

function parseInt8(value: string): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n)) {
    throw new RangeError(
      `bigint value ${value} is outside the safe integer range of JavaScript numbers`,
    );
  }
  return n;
}

function keepText(value: string): string {
  return value;
}

// Passed to this pool only, so the global `pg.types` defaults stay untouched.
const types: pg.CustomTypesConfig = {
  getTypeParser: ((oid: number, format?: 'text' | 'binary') => {
    if (format !== 'binary') {
      if (oid === pg.types.builtins.INT8) return parseInt8;
      if (oid === pg.types.builtins.NUMERIC) return Number;
      // `YYYY-MM-DD` string, never a Date, so calendar days don't shift with time zones.
      if (oid === pg.types.builtins.DATE) return keepText;
    }
    return pg.types.getTypeParser(oid, format);
  }) as pg.CustomTypesConfig['getTypeParser'],
};

export function createDb(options: DbOptions): Db {
  const pool = new pg.Pool({
    connectionString: options.databaseUrl,
    max: 10,
    application_name: 'manqi',
    types,
  });
  pool.on('error', options.onPoolError);
  return new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
}
