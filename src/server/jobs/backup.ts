// `backup.daily` (ARCHITECTURE §12, DECISIONS B-100, B-101 d): once a day at the `backup`
// setting's `time` in the server's time zone; at once on a new installation, and once at the
// next start after a missed run. Off while the setting's `enabled` is false. Built in main.ts,
// because it needs the database URL, the backup directory and `pg_dump`.

import { backupDueIfStartedBefore } from '../../shared/domain/backup.ts';
import {
  BACKUP_JOB_NAME,
  BACKUP_RUNNING_TIMEOUT_MS,
  type BackupDeps,
  backupRun,
  readBackupSettings,
} from '../modules/backup/service.ts';
import type { Job } from './scheduler.ts';

export function backupJob(deps: BackupDeps, timeZone: string): Job {
  return {
    name: BACKUP_JOB_NAME,
    // Nominal only: `dueIfStartedBefore` decides.
    intervalMs: 24 * 3600_000,
    runningTimeoutMs: BACKUP_RUNNING_TIMEOUT_MS,
    dueIfStartedBefore: async ({ db, now }) =>
      backupDueIfStartedBefore(now, await readBackupSettings(db), timeZone),
    run: async ({ now, log }) => {
      await backupRun(deps, now, log);
    },
  };
}
