import { describe, expect, test } from 'vitest';
import { addDays, isDay, mondayOf, todayIn } from './calendar.ts';

describe('calendar days', () => {
  test('today is taken in the site time zone', () => {
    const lateEvening = new Date('2026-11-15T23:30:00Z');
    expect(todayIn('UTC', lateEvening)).toBe('2026-11-15');
    expect(todayIn('Europe/Rome', lateEvening)).toBe('2026-11-16');
    expect(todayIn('America/New_York', lateEvening)).toBe('2026-11-15');
  });

  test('weeks start on Monday, across months and years', () => {
    expect(mondayOf('2026-11-16')).toBe('2026-11-16');
    expect(mondayOf('2026-11-22')).toBe('2026-11-16');
    expect(mondayOf('2026-11-15')).toBe('2026-11-09');
    expect(mondayOf('2027-01-01')).toBe('2026-12-28');
    expect(addDays('2026-12-28', 6)).toBe('2027-01-03');
    expect(addDays('2026-03-30', -7)).toBe('2026-03-23');
  });

  test('isDay accepts only real days', () => {
    expect(isDay('2026-02-28')).toBe(true);
    expect(isDay('2026-02-30')).toBe(false);
    expect(isDay('2026-2-28')).toBe(false);
    expect(isDay(null)).toBe(false);
  });
});
