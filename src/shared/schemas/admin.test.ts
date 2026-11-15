import { expect, test } from 'vitest';
import {
  codeSchema,
  idParamsSchema,
  isTimeZone,
  listQuerySchema,
  timeZoneSchema,
} from './common.ts';
import { createLookupSchema, lookupListQuerySchema, updateLookupSchema } from './lookups.ts';
import { createSiteSchema, updateSiteSchema } from './sites.ts';

const OP_ID = '019a8c7e-0000-7000-8000-0000000000e1';

test('codes are trimmed and upper-cased; A–Z 0–9 _ - only, 1–32, letter or digit first (B-23)', () => {
  expect(codeSchema.parse(' pump-01_a ')).toBe('PUMP-01_A');
  expect(codeSchema.parse('A'.repeat(32))).toBe('A'.repeat(32));
  for (const bad of ['', '-A', '_A', 'A B', 'À1', 'A/B', 'A'.repeat(33)]) {
    expect(codeSchema.safeParse(bad).success, bad).toBe(false);
  }
});

test('time zones: IANA names and UTC', () => {
  expect(isTimeZone('Europe/Rome')).toBe(true);
  expect(isTimeZone('UTC')).toBe(true);
  expect(isTimeZone('Mars/Olympus')).toBe(false);
  expect(timeZoneSchema.parse(' America/New_York ')).toBe('America/New_York');
  expect(timeZoneSchema.safeParse('').success).toBe(false);
});

test('list queries: defaults, bounds and include_archived', () => {
  const schema = listQuerySchema(50, 100);
  expect(schema.parse({})).toEqual({ include_archived: false, limit: 50, offset: 0 });
  expect(schema.parse({ include_archived: 'true', limit: '100', offset: '5' })).toEqual({
    include_archived: true,
    limit: 100,
    offset: 5,
  });
  for (const bad of [
    { limit: '0' },
    { limit: '101' },
    { offset: '-1' },
    { include_archived: 'yes' },
  ]) {
    expect(schema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  }
  expect(lookupListQuerySchema.parse({ category: 'unit' }).category).toBe('unit');
  expect(idParamsSchema.safeParse({ id: 'x' }).success).toBe(false);
});

test('sites: create needs everything; update needs a version and one change', () => {
  expect(
    createSiteSchema.parse({ op_id: OP_ID, code: 'a1', name: ' A ', time_zone: 'UTC' }),
  ).toEqual({ op_id: OP_ID, code: 'A1', name: 'A', time_zone: 'UTC' });
  expect(updateSiteSchema.safeParse({ version: 1, name: 'B' }).success).toBe(true);
  expect(updateSiteSchema.safeParse({ version: 1 }).success).toBe(false);
  expect(updateSiteSchema.safeParse({ version: 0, name: 'B' }).success).toBe(false);
});

test('lookups: sort order defaults to 0; the code cannot be updated', () => {
  expect(
    createLookupSchema.parse({ op_id: OP_ID, category: 'unit', code: 'kg', label: 'Kilogram' }),
  ).toEqual({ op_id: OP_ID, category: 'unit', code: 'KG', label: 'Kilogram', sort_order: 0 });
  expect(updateLookupSchema.safeParse({ version: 1, sort_order: 3 }).success).toBe(true);
  expect(updateLookupSchema.safeParse({ version: 1 }).success).toBe(false);
  expect(updateLookupSchema.safeParse({ version: 1, label: 'X', code: 'NEW' }).success).toBe(false);
});
