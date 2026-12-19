// The `backup` setting (DECISIONS B-100 point 1): one `settings` row, a jsonb object edited on
// the admin page (next M14 task). A missing row, or missing fields, mean the defaults.

import { z } from 'zod';
import { BACKUP_TIME } from '../domain/backup.ts';

export const BACKUP_SETTING_KEY = 'backup';

export const backupSettingsSchema = z.object({
  /** Automatic daily backup; off when PostgreSQL is backed up another way. */
  enabled: z.boolean().default(true),
  /** `HH:MM` in the server's time zone. */
  time: z.string().regex(BACKUP_TIME).default('02:00'),
  /** Backups to keep (PLT-05). */
  keep: z.number().int().min(1).max(30).default(7),
  /** *Always keep free*, whole GB (1024³ bytes) on the backup directory's disk. */
  reserve_gb: z.number().int().min(1).max(1000).default(2),
});
export type BackupSettings = z.infer<typeof backupSettingsSchema>;

export const DEFAULT_BACKUP_SETTINGS: BackupSettings = backupSettingsSchema.parse({});
