// Backups on the admin's System page (DECISIONS B-100): the `backup` setting (point 1), one
// `settings` row with a jsonb object; a missing row, or missing fields, mean the defaults. Also
// the types of the /backups API.

import { z } from 'zod';
import { BACKUP_TIME, type BackupOutcome, type PgDumpStatus } from '../domain/backup.ts';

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

/** `PUT /backups/settings`: all four values (B-100 point 1). Saving equal values changes nothing. */
export const updateBackupSettingsSchema = z
  .object({
    enabled: z.boolean(),
    time: z.string().regex(BACKUP_TIME, 'must be HH:MM, 00:00–23:59'),
    keep: z.number().int().min(1).max(30),
    reserve_gb: z.number().int().min(1).max(1000),
  })
  .strict();

/** One kept backup: ManQI's own files in the backup directory, newest first. */
export type BackupFileInfo = { name: string; at: string; size_bytes: number };

/** `GET /backups`: the *Backups* section of the System page (B-100 points 4, 5, 7). */
export type BackupStatus = {
  settings: BackupSettings;
  /** The server's time zone: `time` and every time on the page are in it. */
  time_zone: string;
  /** MANQI_BACKUP_DIR; shown, never editable in the app (B-100 point 4). */
  backup_dir: string;
  /** Free space of the backup directory's disk; null when it cannot be read. */
  free_bytes: number | null;
  /** Total size of the kept backups. */
  total_bytes: number;
  backups: BackupFileInfo[];
  /** The latest run of the job, `manqi backup` or *Back up now*; null before the first. */
  last_run: {
    outcome: BackupOutcome;
    started_at: string | null;
    finished_at: string | null;
    /** The reason of a failed or skipped run. */
    error: string | null;
  } | null;
  /** Null while backups are off. */
  next_run: { at: string; due_now: boolean } | null;
  pg_dump: { status: PgDumpStatus; version: number | null; server_version: number };
  /** A backup is running now: *Back up now* is disabled. */
  running: boolean;
};

/** `POST /backups/run` (`202`): the run that started; its result shows in `GET /backups`. */
export type BackupRunStarted = { id: string };
