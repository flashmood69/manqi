import { sql } from 'kysely';
import { afterAll, describe, expect, test } from 'vitest';
import { likeContains } from '../../../src/server/db/sql.ts';
import { createTestDb } from '../../helpers/testDatabase.ts';

const db = createTestDb();
afterAll(() => db.destroy());

const WORDS = ['100%', '100 percent', 'a_b', 'axb', 'C:\\dir', 'C:dir', 'Pump A', 'pump b'];

/** Runs `ILIKE likeContains(term)` against a fixed word list on a real PostgreSQL. */
async function search(term: string): Promise<string[]> {
  const { rows } = await sql<{ w: string }>`
    select w
    from unnest(${WORDS}::text[]) as words (w)
    where w ilike ${likeContains(term)}
    order by w collate "C"
  `.execute(db);
  return rows.map((r) => r.w);
}

describe('likeContains', () => {
  test('escapes %, _ and \\ and wraps the term in %', () => {
    expect(likeContains('a%b_c\\d')).toBe('%a\\%b\\_c\\\\d%');
    expect(likeContains('pump')).toBe('%pump%');
  });

  test('matches a substring case-insensitively with ILIKE', async () => {
    expect(await search('PUMP')).toEqual(['Pump A', 'pump b']);
  });

  test('% in the term matches only a literal %', async () => {
    expect(await search('100%')).toEqual(['100%']);
  });

  test('_ in the term matches only a literal _', async () => {
    expect(await search('a_b')).toEqual(['a_b']);
  });

  test('\\ in the term matches only a literal \\', async () => {
    expect(await search(':\\d')).toEqual(['C:\\dir']);
  });

  test('an empty term matches everything', async () => {
    expect(await search('')).toHaveLength(WORDS.length);
  });
});
