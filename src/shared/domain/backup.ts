// Rules of the automatic database backups (ARCHITECTURE §6.4, §12, §14; DECISIONS B-100,
// B-101). Pure: the server measures the disk, lists the directory and runs `pg_dump`, and passes
// what it found in, together with the time.

import { zoneOffsetMs } from './kpi.ts';
import { addDays, siteToday } from './pm.ts';

// --- File names --------------------------------------------------------------------------

/**
 * A backup is `manqi-<UTC instant to the millisecond>.dump`, e.g.
 * `manqi-20261219T020000123Z.dump`. Only files with this name are ever counted or removed.
 */
const BACKUP_NAME = /^manqi-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(\d{3})Z\.dump$/;

/** `pg_dump` writes here first; renamed to the backup's name only on success (B-100 point 3). */
export const BACKUP_TEMP_SUFFIX = '.tmp';

export function backupFileName(at: Date): string {
  const iso = at.toISOString(); // 2026-12-19T02:00:00.123Z
  return `manqi-${iso.slice(0, 10).replaceAll('-', '')}T${iso.slice(11, 19).replaceAll(':', '')}${iso.slice(20, 23)}Z.dump`;
}

/** When the backup `name` was started; null for any other file. */
export function backupFileInstant(name: string): Date | null {
  const m = BACKUP_NAME.exec(name);
  if (!m) return null;
  const [, y, mo, d, h, mi, s, ms] = m.map(Number) as number[];
  const t = Date.UTC(y as number, (mo as number) - 1, d, h, mi, s, ms);
  const at = new Date(t);
  // Reject impossible dates such as month 13, which Date.UTC would roll over.
  return backupFileName(at) === name ? at : null;
}

/** A temporary file left behind by an interrupted run (removed before the next run). */
export function isBackupTempFile(name: string): boolean {
  return (
    name.endsWith(BACKUP_TEMP_SUFFIX) &&
    backupFileInstant(name.slice(0, -BACKUP_TEMP_SUFFIX.length)) !== null
  );
}

export type BackupFile = { name: string; at: Date };

/** The backups among the directory's file names, newest first. */
export function backupFiles(names: readonly string[]): BackupFile[] {
  const files: BackupFile[] = [];
  for (const name of names) {
    const at = backupFileInstant(name);
    if (at) files.push({ name, at });
  }
  return files.sort((a, b) => b.at.getTime() - a.at.getTime());
}

/**
 * Retention (PLT-05, B-100 point 2): the backups beyond the newest `keep`. Called only after a
 * successful backup, so the new one is among those kept. Other files are never returned.
 */
export function backupsToDelete(names: readonly string[], keep: number): string[] {
  return backupFiles(names)
    .slice(Math.max(1, keep))
    .map((f) => f.name);
}

// --- Free space --------------------------------------------------------------------------

/** *Always keep free* is in whole GB of 1024³ bytes, as Windows and most file managers show. */
export const GB = 1024 ** 3;

export type BackupPreflightInput = {
  /** Free space of the backup directory, for the service user. */
  free_bytes: number;
  /** The latest backup's size, or the database size when there is none. */
  estimate_bytes: number;
  reserve_gb: number;
};

export type BackupPreflight =
  | { ok: true }
  | { ok: false; needed_bytes: number; free_bytes: number; message: string };

/** How a skipped run's error starts; it is recorded as `failed` (B-100 point 3). */
const SKIPPED_PREFIX = 'not enough free space:';

/** One decimal, binary units: `512 B`, `1.5 GB`. */
export function formatBytes(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return unit === 0 ? `${bytes} B` : `${value.toFixed(1)} ${units[unit]}`;
}

/**
 * The pre-flight check (B-100 point 3): the run is skipped when the new backup would leave less
 * than *Always keep free* on the backup directory's disk.
 */
export function backupPreflight(input: BackupPreflightInput): BackupPreflight {
  const needed = input.estimate_bytes + input.reserve_gb * GB;
  if (input.free_bytes >= needed) return { ok: true };
  return {
    ok: false,
    needed_bytes: needed,
    free_bytes: input.free_bytes,
    message: `${SKIPPED_PREFIX} needs ${formatBytes(needed)}, has ${formatBytes(input.free_bytes)}`,
  };
}

// --- Daily schedule ----------------------------------------------------------------------

/** `HH:MM`, 00:00–23:59. */
export const BACKUP_TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** The instant at which the wall clock of `timeZone` shows `time` on `day` (`YYYY-MM-DD`). */
function wallInstant(day: string, time: string, timeZone: string): Date {
  const wall = Date.parse(`${day}T${time}:00Z`);
  // Where DST skips the time (spring), this lands just after the gap; where it repeats (autumn),
  // on one of the two.
  let t = wall - zoneOffsetMs(wall, timeZone);
  t = wall - zoneOffsetMs(t, timeZone);
  return new Date(t);
}

/** The latest instant at or before `now` when the daily backup was due (`time` in `timeZone`). */
export function lastScheduledRun(now: Date, time: string, timeZone: string): Date {
  const today = siteToday(now, timeZone);
  const atToday = wallInstant(today, time, timeZone);
  if (atToday.getTime() <= now.getTime()) return atToday;
  const yesterday = siteToday(new Date(atToday.getTime() - 24 * 3600_000), timeZone);
  return wallInstant(yesterday, time, timeZone);
}

/** The first instant after `now` when the daily backup is due (`time` in `timeZone`). */
export function nextScheduledRun(now: Date, time: string, timeZone: string): Date {
  // The latest scheduled run is today's when it has passed, else yesterday's: either way the
  // one of the day after it is still to come.
  const last = lastScheduledRun(now, time, timeZone);
  return wallInstant(addDays(siteToday(last, timeZone), 1), time, timeZone);
}

export type BackupNextRun = {
  /** The next scheduled time. */
  at: Date;
  /** Never run, or a scheduled run was missed: it runs at the scheduler's next tick. */
  due_now: boolean;
};

/** When the daily backup runs next (B-100 point 7); null while backups are off. */
export function backupNextRun(input: {
  enabled: boolean;
  time: string;
  /** `job_state.last_started_at` of `backup.daily`. */
  last_started_at: Date | null;
  now: Date;
  timeZone: string;
}): BackupNextRun | null {
  if (!input.enabled) return null;
  const last = lastScheduledRun(input.now, input.time, input.timeZone);
  return {
    at: nextScheduledRun(input.now, input.time, input.timeZone),
    due_now: input.last_started_at === null || input.last_started_at.getTime() < last.getTime(),
  };
}

/**
 * The daily job runs when its last start was before the latest scheduled time (B-101 d): a new
 * installation (no start yet) at once, a run missed while ManQI was stopped once at the next
 * start. Returns the scheduler's "started at or before" bound; null when backups are off.
 */
export function backupDueIfStartedBefore(
  now: Date,
  settings: { enabled: boolean; time: string },
  timeZone: string,
): Date | null {
  if (!settings.enabled) return null;
  return new Date(lastScheduledRun(now, settings.time, timeZone).getTime() - 1);
}

export type BackupOutcome = 'running' | 'succeeded' | 'failed' | 'skipped';

/** A run's outcome for the admin page: a skip is stored as `failed` with the free-space message. */
export function backupOutcome(
  status: 'running' | 'succeeded' | 'failed',
  error: string | null,
): BackupOutcome {
  if (status === 'failed' && error?.startsWith(SKIPPED_PREFIX)) return 'skipped';
  return status;
}

// --- pg_dump -----------------------------------------------------------------------------

/** The major version in `pg_dump --version` output, e.g. 18 for `pg_dump (PostgreSQL) 18.7`. */
export function parsePgDumpVersion(output: string): number | null {
  const m = /\(PostgreSQL\)\s+(\d+)/.exec(output);
  return m ? Number(m[1]) : null;
}

/** The major version from `server_version_num` (180007 → 18). */
export function serverMajorVersion(serverVersionNum: number): number {
  return Math.floor(serverVersionNum / 10000);
}

export type PgDumpStatus = 'ok' | 'missing' | 'too_old';

/** `pg_dump` must be the server's major version or newer (ARCHITECTURE §6.4). */
export function pgDumpStatus(dumpMajor: number | null, serverMajor: number): PgDumpStatus {
  if (dumpMajor === null) return 'missing';
  return dumpMajor >= serverMajor ? 'ok' : 'too_old';
}

// --- Readiness ---------------------------------------------------------------------------

/** No successful backup for longer than this reports the readiness check as `error`. */
export const BACKUP_MAX_AGE_MS = 26 * 3600_000;

export type BackupReadinessInput = {
  enabled: boolean;
  pg_dump: PgDumpStatus;
  /** `job_state.last_status` of `backup.daily`; null before the first run. */
  last_status: 'running' | 'succeeded' | 'failed' | null;
  /** The newest backup in the backup directory. */
  last_success_at: Date | null;
  now: Date;
};

export type BackupReadiness = {
  status: 'ok' | 'error';
  reason: null | 'pg_dump_missing' | 'pg_dump_too_old' | 'last_run_failed' | 'no_recent_backup';
};

/**
 * The `backup` check of `/health/ready` (B-100 point 7, B-101 c). Reported only: it never makes
 * ManQI "not ready". Always ok while backups are off.
 */
export function backupReadiness(input: BackupReadinessInput): BackupReadiness {
  if (!input.enabled) return { status: 'ok', reason: null };
  if (input.pg_dump === 'missing') return { status: 'error', reason: 'pg_dump_missing' };
  if (input.pg_dump === 'too_old') return { status: 'error', reason: 'pg_dump_too_old' };
  if (input.last_status === 'failed') return { status: 'error', reason: 'last_run_failed' };
  const last = input.last_success_at;
  if (last === null || input.now.getTime() - last.getTime() > BACKUP_MAX_AGE_MS) {
    return { status: 'error', reason: 'no_recent_backup' };
  }
  return { status: 'ok', reason: null };
}
