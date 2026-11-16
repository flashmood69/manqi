import { expect, test } from 'vitest';
import { formatDay, formatInstant, formatNumber, formatPercent } from './format.ts';

test('instants are shown in the given time zone', () => {
  const iso = '2026-11-15T23:30:00.000Z';
  expect(formatInstant(iso, 'UTC')).toBe('Nov 15, 2026, 11:30 PM');
  expect(formatInstant(iso, 'Europe/Rome')).toBe('Nov 16, 2026, 12:30 AM');
});

test('calendar dates never shift; malformed values are shown as they are', () => {
  expect(formatDay('2024-02-29')).toBe('Feb 29, 2024');
  expect(formatDay('not a date')).toBe('not a date');
});

test('numbers are grouped and keep their decimals', () => {
  expect(formatNumber(1234.5)).toBe('1,234.5');
  expect(formatNumber(0.125)).toBe('0.125');
});

test('formatPercent rounds a ratio to a whole percentage', () => {
  expect(formatPercent(0.5)).toBe('50%');
  expect(formatPercent(4 / 9)).toBe('44%');
  expect(formatPercent(1)).toBe('100%');
});
