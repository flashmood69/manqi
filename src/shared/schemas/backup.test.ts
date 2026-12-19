import { expect, test } from 'vitest';
import { backupSettingsSchema, DEFAULT_BACKUP_SETTINGS } from './backup.ts';

test('the defaults of B-100: on, 02:00, keep 7, keep 2 GB free', () => {
  expect(DEFAULT_BACKUP_SETTINGS).toEqual({ enabled: true, time: '02:00', keep: 7, reserve_gb: 2 });
  expect(backupSettingsSchema.parse({ keep: 3 })).toEqual({ ...DEFAULT_BACKUP_SETTINGS, keep: 3 });
});

test('values outside the ranges are refused', () => {
  for (const bad of [
    { time: '24:00' },
    { keep: 0 },
    { keep: 31 },
    { keep: 1.5 },
    { reserve_gb: 0 },
    { reserve_gb: 1001 },
    { enabled: 'yes' },
  ]) {
    expect(backupSettingsSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  }
});
