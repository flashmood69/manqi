import { describe, expect, test } from 'vitest';
import {
  checkReadingTime,
  DEFAULT_IOT_SETTINGS,
  isReadingValue,
  latestInOrder,
  normalizeAssetCode,
  normalizeSensorKey,
  parseInstant,
  READING_REJECTIONS,
  RETENTION_MARGIN_DAYS,
  retentionCutoff,
} from './ingest.ts';

describe('identifiers (contracts/iot.md §1.1)', () => {
  test.each([
    ['PUMP-03', 'PUMP-03'],
    [' pump-03 ', 'PUMP-03'],
    ['a_1', 'A_1'],
    ['X'.repeat(32), 'X'.repeat(32)],
    ['', null],
    ['-PUMP', null],
    ['PUMP 03', null],
    ['PUMP/03', null],
    ['X'.repeat(33), null],
  ])('asset code %j → %j', (text, code) => {
    expect(normalizeAssetCode(text)).toBe(code);
  });

  test.each([
    ['pressure', 'pressure'],
    [' Bearing_Temp-2 ', 'bearing_temp-2'],
    ['', null],
    ['_x', null],
    ['a/b', null],
    ['a+b', null],
    ['#', null],
    ['x'.repeat(33), null],
  ])('sensor key %j → %j', (text, key) => {
    expect(normalizeSensorKey(text)).toBe(key);
  });
});

describe('values (§1.2)', () => {
  test.each([
    [4.2, true],
    [0, true],
    [-1e300, true],
    [Number.NaN, false],
    [Number.POSITIVE_INFINITY, false],
    ['4.2', false],
    [true, false],
    [null, false],
    [undefined, false],
  ])('%j → %j', (value, ok) => {
    expect(isReadingValue(value)).toBe(ok);
  });
});

describe('parseInstant (§1.3)', () => {
  test.each([
    ['2026-11-14T10:00:00Z', '2026-11-14T10:00:00.000Z'],
    ['2026-11-14t10:00:00z', '2026-11-14T10:00:00.000Z'],
    ['2026-11-14T11:00:00.250+01:00', '2026-11-14T10:00:00.250Z'],
    ['2026-11-14T10:00:00.123456789Z', '2026-11-14T10:00:00.123Z'],
    ['2026-11-14T10:00:00.5Z', '2026-11-14T10:00:00.500Z'],
    ['2026-11-14T05:30:00-04:30', '2026-11-14T10:00:00.000Z'],
    ['2024-02-29T00:00:00Z', '2024-02-29T00:00:00.000Z'],
  ])('%s → %s', (text, iso) => {
    expect(parseInstant(text)?.toISOString()).toBe(iso);
  });

  test.each([
    '2026-11-14T10:00:00',
    '2026-11-14 10:00:00Z',
    '2026-11-14',
    '1731578400',
    '2026-02-30T00:00:00Z',
    '2025-02-29T00:00:00Z',
    '2026-13-01T00:00:00Z',
    '2026-11-14T24:00:00Z',
    '2026-11-14T10:60:00Z',
    '2026-11-14T10:00:60Z',
    '2026-11-14T10:00:00+24:00',
    '2026-11-14T10:00:00+01:60',
    '2026-11-14T10:00:00+0100',
    ' 2026-11-14T10:00:00Z',
  ])('%s is refused', (text) => {
    expect(parseInstant(text)).toBeNull();
  });
});

describe('checkReadingTime (B-07)', () => {
  const now = new Date('2026-11-20T12:00:00.000Z');
  test.each([
    ['2026-11-20T12:05:00.000Z', null],
    ['2026-11-20T12:05:00.001Z', 'AT_IN_FUTURE'],
    ['2026-08-22T12:00:00.000Z', null],
    ['2026-08-22T11:59:59.999Z', 'AT_TOO_OLD'],
  ])('%s → %s', (iso, result) => {
    expect(checkReadingTime(new Date(iso), now, DEFAULT_IOT_SETTINGS)).toBe(result);
  });

  test('the retention window comes from the settings', () => {
    const at = new Date('2026-11-18T12:00:00.000Z');
    expect(checkReadingTime(at, now, { raw_retention_days: 1 })).toBe('AT_TOO_OLD');
  });
});

describe('retentionCutoff (B-92)', () => {
  test('the retention window plus the margin, so accepted readings keep their whole day', () => {
    const now = new Date('2026-11-20T12:00:00.000Z');
    expect(retentionCutoff(now, DEFAULT_IOT_SETTINGS).toISOString()).toBe(
      '2026-08-20T12:00:00.000Z',
    );
    expect(RETENTION_MARGIN_DAYS).toBe(2);
    // The oldest accepted reading is 2 days younger than the cutoff.
    const oldest = new Date(now.getTime() - 90 * 86_400_000);
    expect(checkReadingTime(oldest, now, DEFAULT_IOT_SETTINGS)).toBeNull();
    expect(oldest.getTime() - retentionCutoff(now, DEFAULT_IOT_SETTINGS).getTime()).toBe(
      2 * 86_400_000,
    );
  });
});

describe('latestInOrder (§1.4)', () => {
  const at = (iso: string) => new Date(iso);
  test('the newest reading after the stored one, per sensor; ties keep the first', () => {
    const readings = [
      { sensor_id: 'a', at: at('2026-11-20T10:00:00Z'), value: 1 },
      { sensor_id: 'a', at: at('2026-11-20T10:02:00Z'), value: 2 },
      { sensor_id: 'a', at: at('2026-11-20T10:01:00Z'), value: 3 },
      { sensor_id: 'b', at: at('2026-11-20T09:00:00Z'), value: 4 },
      { sensor_id: 'c', at: at('2026-11-20T08:00:00Z'), value: 5 },
      { sensor_id: 'c', at: at('2026-11-20T08:00:00Z'), value: 6 },
      { sensor_id: 'd', at: at('2026-11-20T07:00:00Z'), value: 7 },
    ];
    const lastAt = new Map<string, Date | null>([
      ['a', at('2026-11-20T09:00:00Z')],
      // Equal to the stored reading: not in order.
      ['b', at('2026-11-20T09:00:00Z')],
      ['c', null],
    ]);
    const latest = latestInOrder(readings, lastAt);
    expect([...latest.entries()].map(([id, r]) => [id, r.value])).toEqual([
      ['a', 2],
      ['c', 5],
      // A sensor without a known last reading takes its newest.
      ['d', 7],
    ]);
  });
});

test('rejection codes are the contract’s', () => {
  expect(READING_REJECTIONS).toHaveLength(9);
});
