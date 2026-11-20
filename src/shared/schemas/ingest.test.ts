import { expect, test } from 'vitest';
import { ingestBodySchema } from './ingest.ts';

test('one set becomes a list of one; a list stays a list', () => {
  const set = { asset: 'P-1', readings: { a: 1 } };
  expect(ingestBodySchema.parse(set)).toEqual([set]);
  expect(ingestBodySchema.parse([set, { ...set, at: '2026-11-20T10:00:00Z' }])).toHaveLength(2);
});

test('values are not checked here: they are per-reading rejections', () => {
  expect(ingestBodySchema.parse({ asset: '??', readings: { 'a/b': 'x' } })).toEqual([
    { asset: '??', readings: { 'a/b': 'x' } },
  ]);
});

test('the shape is checked: fields, empty readings, at most 500 readings in all', () => {
  const readings = (n: number) =>
    Object.fromEntries(Array.from({ length: n }, (_, i) => [`s${i}`, 1]));
  for (const bad of [
    [],
    42,
    { readings: { a: 1 } },
    { asset: 'P', readings: {} },
    { asset: 'P', at: 5, readings: { a: 1 } },
    { asset: 'P', time: 'x', readings: { a: 1 } },
    { asset: 'P', readings: readings(501) },
    [
      { asset: 'P', readings: readings(300) },
      { asset: 'Q', readings: readings(201) },
    ],
  ]) {
    expect(ingestBodySchema.safeParse(bad).success, JSON.stringify(bad).slice(0, 60)).toBe(false);
  }
  expect(ingestBodySchema.safeParse({ asset: 'P', readings: readings(500) }).success).toBe(true);
});
