import { sql } from 'kysely';
import pg from 'pg';
import { afterAll, describe, expect, test } from 'vitest';
import { createTestDb } from '../../helpers/testDatabase.ts';

const db = createTestDb();
afterAll(() => db.destroy());

describe('createDb', () => {
  test('connects and identifies itself as manqi', async () => {
    const { rows } = await sql<{ name: string }>`
      select current_setting('application_name') as name
    `.execute(db);
    expect(rows).toEqual([{ name: 'manqi' }]);
  });

  test('runs on PostgreSQL 18 or later', async () => {
    const { rows } = await sql<{ v: number }>`
      select current_setting('server_version_num')::int as v
    `.execute(db);
    expect(rows[0]?.v).toBeGreaterThanOrEqual(180000);
  });
});

describe('type parsers (ARCHITECTURE §6.1)', () => {
  test('int8, numeric and date are returned as number, number and YYYY-MM-DD string', async () => {
    const { rows } = await sql`
      select
        42::int8 as small_bigint,
        -9007199254740991::int8 as min_safe,
        9007199254740991::int8 as max_safe,
        (select count(*) from (values (1), (2), (3)) as v(x)) as row_count,
        12.345::numeric(14,3) as quantity,
        99999999999.999::numeric(14,3) as max_quantity,
        -0.001::numeric(14,3) as negative_quantity,
        '2026-03-29'::date as day,
        '0001-01-01'::date as first_day
    `.execute(db);
    expect(rows).toEqual([
      {
        small_bigint: 42,
        min_safe: -9007199254740991,
        max_safe: 9007199254740991,
        row_count: 3,
        quantity: 12.345,
        max_quantity: 99999999999.999,
        negative_quantity: -0.001,
        day: '2026-03-29',
        first_day: '0001-01-01',
      },
    ]);
  });

  test('dates do not shift with the session time zone', async () => {
    await db.connection().execute(async (conn) => {
      await sql`set time zone 'Pacific/Kiritimati'`.execute(conn);
      const { rows } = await sql`select '2026-03-29'::date as day`.execute(conn);
      expect(rows).toEqual([{ day: '2026-03-29' }]);
      await sql`reset time zone`.execute(conn);
    });
  });

  test('NULL stays null', async () => {
    const { rows } = await sql`
      select null::int8 as a, null::numeric as b, null::date as c
    `.execute(db);
    expect(rows).toEqual([{ a: null, b: null, c: null }]);
  });

  test('int8 outside the safe integer range fails instead of losing precision', async () => {
    await expect(sql`select 9007199254740992::int8 as n`.execute(db)).rejects.toThrow(
      'bigint value 9007199254740992 is outside the safe integer range of JavaScript numbers',
    );
    await expect(sql`select -9007199254740992::int8 as n`.execute(db)).rejects.toThrow(RangeError);
  });

  test('other types keep the pg defaults (timestamptz → Date, int4 → number)', async () => {
    const { rows } = await sql<{ at: Date; n: number }>`
      select '2026-03-29T01:30:00Z'::timestamptz as at, 7::int4 as n
    `.execute(db);
    expect(rows[0]?.at).toEqual(new Date('2026-03-29T01:30:00Z'));
    expect(rows[0]?.n).toBe(7);
  });

  test('does not change the global pg type parsers', () => {
    expect(pg.types.getTypeParser(pg.types.builtins.INT8)('5')).toBe('5');
    expect(pg.types.getTypeParser(pg.types.builtins.NUMERIC)('1.5')).toBe('1.5');
  });
});
