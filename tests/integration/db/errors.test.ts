import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { Db } from '../../../src/server/db/connection.ts';
import {
  isCheckViolation,
  isForeignKeyViolation,
  isUniqueViolation,
} from '../../../src/server/db/errors.ts';
import { createTestDb } from '../../helpers/testDatabase.ts';

const db = createTestDb();
afterAll(() => db.destroy());

// Temporary tables live in one session, so every statement runs on one pinned connection.
async function failure(run: (conn: Db) => Promise<unknown>): Promise<unknown> {
  return db
    .connection()
    .execute(async (conn) => {
      await sql`
        create temp table if not exists parent (
          id int primary key,
          code text constraint parent_code_key unique,
          qty int constraint parent_qty_check check (qty >= 0)
        )
      `.execute(conn);
      await sql`
        create temp table if not exists child (
          id int primary key,
          parent_id int constraint child_parent_fk references parent (id)
        )
      `.execute(conn);
      await sql`truncate child, parent`.execute(conn);
      await sql`insert into parent (id, code, qty) values (1, 'P-1', 0)`.execute(conn);
      await run(conn);
      throw new Error('expected the statement to fail');
    })
    .catch((err: unknown) => err);
}

let unique: unknown;
let foreignKey: unknown;
let check: unknown;

beforeAll(async () => {
  unique = await failure((c) =>
    sql`insert into parent (id, code, qty) values (2, 'P-1', 0)`.execute(c),
  );
  foreignKey = await failure((c) =>
    sql`insert into child (id, parent_id) values (1, 999)`.execute(c),
  );
  check = await failure((c) => sql`update parent set qty = -1 where id = 1`.execute(c));
});

describe('isUniqueViolation', () => {
  test('recognizes SQLSTATE 23505, optionally by constraint name', () => {
    expect(isUniqueViolation(unique)).toBe(true);
    expect(isUniqueViolation(unique, 'parent_code_key')).toBe(true);
    expect(isUniqueViolation(unique, 'other_key')).toBe(false);
  });

  test('is false for other violations', () => {
    expect(isUniqueViolation(foreignKey)).toBe(false);
    expect(isUniqueViolation(check)).toBe(false);
  });
});

describe('isForeignKeyViolation', () => {
  test('recognizes SQLSTATE 23503, optionally by constraint name', () => {
    expect(isForeignKeyViolation(foreignKey)).toBe(true);
    expect(isForeignKeyViolation(foreignKey, 'child_parent_fk')).toBe(true);
    expect(isForeignKeyViolation(foreignKey, 'other_fk')).toBe(false);
  });

  test('is false for other violations', () => {
    expect(isForeignKeyViolation(unique)).toBe(false);
    expect(isForeignKeyViolation(check)).toBe(false);
  });
});

describe('isCheckViolation', () => {
  test('recognizes SQLSTATE 23514, optionally by constraint name', () => {
    expect(isCheckViolation(check)).toBe(true);
    expect(isCheckViolation(check, 'parent_qty_check')).toBe(true);
    expect(isCheckViolation(check, 'other_check')).toBe(false);
  });

  test('is false for other violations', () => {
    expect(isCheckViolation(unique)).toBe(false);
    expect(isCheckViolation(foreignKey)).toBe(false);
  });
});

test('every helper is false for values that are not database errors', async () => {
  const syntaxError = await sql`selec 1`.execute(db).catch((err: unknown) => err);
  const values = [new Error('boom'), null, undefined, 'unique', { code: '23505' }, syntaxError];
  for (const value of values) {
    expect(isUniqueViolation(value)).toBe(false);
    expect(isForeignKeyViolation(value)).toBe(false);
    expect(isCheckViolation(value)).toBe(false);
  }
});

test('works on errors raised inside a transaction', async () => {
  const err = await db
    .transaction()
    .execute(async (trx) => {
      await sql`create temp table t (code text unique) on commit drop`.execute(trx);
      await sql`insert into t values ('A'), ('A')`.execute(trx);
    })
    .catch((e: unknown) => e);
  expect(isUniqueViolation(err)).toBe(true);
});
