// Automatic database backups (ARCHITECTURE §6.4, §12; PRD PLT-05, NFR-14; DECISIONS B-100,
// B-101). One code path for the daily job, `manqi backup`, the pre-migration backup at start-up
// and the System page's *Back up now*:
//
//   pre-flight free-space check → `pg_dump --format=custom` into a temporary file → rename on
//   success → retention (only now are older backups removed).
//
// The rules are pure (`shared/domain/backup.ts`); this module measures the disk, lists the
// backup directory and runs `pg_dump`. It also serves the System page's *Backups* section:
// its status, the `backup` setting and *Back up now* (B-100 points 1, 5, 7). The database password reaches `pg_dump` through
// PGPASSWORD, never on its command line.

import { execFile } from 'node:child_process';
import { mkdir, readdir, rename, rm, stat, statfs } from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual, promisify } from 'node:util';
import { sql, type Transaction } from 'kysely';
import {
  BACKUP_TEMP_SUFFIX,
  type BackupFile,
  type BackupReadiness,
  backupFileName,
  backupFiles,
  backupNextRun,
  backupOutcome,
  backupPreflight,
  backupReadiness,
  backupsToDelete,
  isBackupTempFile,
  type PgDumpStatus,
  parsePgDumpVersion,
  pgDumpStatus,
  serverMajorVersion,
} from '../../../shared/domain/backup.ts';
import { AppError } from '../../../shared/errors.ts';
import { newId } from '../../../shared/ids.ts';
import type { SessionUser } from '../../../shared/schemas/auth.ts';
import {
  BACKUP_SETTING_KEY,
  type BackupFileInfo,
  type BackupSettings,
  type BackupStatus,
  backupSettingsSchema,
  DEFAULT_BACKUP_SETTINGS,
} from '../../../shared/schemas/backup.ts';
import { audit, userActor } from '../../audit.ts';
import type { Db } from '../../db/connection.ts';
import type { Database } from '../../db/schema.ts';
import { claimJob, errorMessage, finishJob } from '../../jobs/scheduler.ts';
import { notify } from '../notifications/service.ts';

const run = promisify(execFile);

/** The `job_state` row shared by the daily job and manual runs (B-100 point 3). */
export const BACKUP_JOB_NAME = 'backup.daily';

/** A run marked `running` for longer than this counts as crashed (it no longer blocks runs). */
export const BACKUP_RUNNING_TIMEOUT_MS = 6 * 3600_000;

/** The `pg_dump` program: MANQI_PG_DUMP, no extra arguments (tests put a fake behind `node`). */
export type PgDumpCommand = { file: string; args: readonly string[] };

export type BackupDeps = {
  db: Db;
  /** MANQI_DATABASE_URL: the database `pg_dump` saves. */
  databaseUrl: string;
  /** MANQI_BACKUP_DIR (absolute). */
  backupDir: string;
  pgDump: PgDumpCommand;
  /** Free bytes of a directory for the service user; `statfs` unless a test passes another. */
  freeBytes?: (dir: string) => Promise<number>;
};

export type BackupResult = {
  /** File name in the backup directory. */
  file: string;
  size_bytes: number;
  /** Older backups removed by retention. */
  deleted: string[];
};

async function statfsFreeBytes(dir: string): Promise<number> {
  const stats = await statfs(dir);
  return stats.bavail * stats.bsize;
}

/** The `backup` setting with the defaults for a missing row or missing fields (B-100 point 1). */
export async function readBackupSettings(db: Db | Transaction<Database>): Promise<BackupSettings> {
  const row = await db
    .selectFrom('settings')
    .select('setting_value')
    .where('setting_key', '=', BACKUP_SETTING_KEY)
    .executeTakeFirst();
  if (!row) return DEFAULT_BACKUP_SETTINGS;
  const parsed = backupSettingsSchema.safeParse(row.setting_value);
  // Only the admin page writes it, validated; anything else falls back to the safe defaults.
  return parsed.success ? parsed.data : DEFAULT_BACKUP_SETTINGS;
}

/** The backups in the directory (newest first); none when the directory does not exist yet. */
export async function listBackups(backupDir: string): Promise<BackupFile[]> {
  return backupFiles(await readNames(backupDir));
}

async function readNames(dir: string): Promise<string[]> {
  try {
    return await readdir(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
}

export type PgDumpCheck = { status: PgDumpStatus; dump_major: number | null; server_major: number };

/** Runs `pg_dump --version` and compares it with the server (same major version or newer). */
export async function checkPgDump(db: Db, pgDump: PgDumpCommand): Promise<PgDumpCheck> {
  const version = await sql<{ num: string }>`select current_setting('server_version_num') as num`
    .execute(db)
    .then((r) => r.rows[0]?.num);
  const serverMajor = serverMajorVersion(Number(version));
  let dumpMajor: number | null = null;
  try {
    const { stdout } = await run(pgDump.file, [...pgDump.args, '--version'], {
      timeout: 10_000,
      windowsHide: true,
    });
    dumpMajor = parsePgDumpVersion(stdout);
  } catch {
    // Not found, not executable or failing: missing.
  }
  return {
    status: pgDumpStatus(dumpMajor, serverMajor),
    dump_major: dumpMajor,
    server_major: serverMajor,
  };
}

/** The database's size on disk, the estimate when there is no backup yet. */
async function databaseSize(db: Db): Promise<number> {
  const result = await sql<{
    size: string;
  }>`select pg_database_size(current_database())::text as size`.execute(db);
  return Number(result.rows[0]?.size);
}

/** `--dbname` without the password, which goes into PGPASSWORD instead. */
function connection(databaseUrl: string): { dbname: string; env: NodeJS.ProcessEnv } {
  const url = new URL(databaseUrl);
  const password = decodeURIComponent(url.password);
  url.password = '';
  return { dbname: url.toString(), env: password ? { PGPASSWORD: password } : {} };
}

/** The last line `pg_dump` wrote to stderr: the reason it failed, without connection secrets. */
function pgDumpFailure(err: unknown): string {
  const stderr = String((err as { stderr?: unknown }).stderr ?? '').trim();
  const last = stderr.split(/\r?\n/).filter(Boolean).at(-1);
  return `pg_dump failed: ${(last ?? errorMessage(err)).slice(0, 500)}`;
}

/**
 * Takes one backup with `settings` (B-100 points 2–4). Throws when it is skipped
 * (free space, `pg_dump` unusable) or fails, with the reason that `job_state`, the log and the
 * admins see; then no backup file is left behind and nothing is
 * deleted. Touches neither `job_state` nor notifications: the callers do.
 */
export async function takeBackup(
  deps: BackupDeps,
  now: Date,
  settings: Pick<BackupSettings, 'keep' | 'reserve_gb'>,
): Promise<BackupResult> {
  const { db, backupDir } = deps;
  await mkdir(backupDir, { recursive: true });

  // A run killed mid-dump leaves its temporary file; it only takes space.
  const names = await readNames(backupDir);
  for (const name of names.filter(isBackupTempFile)) {
    await rm(path.join(backupDir, name), { force: true });
  }

  const pgDump = await checkPgDump(db, deps.pgDump);
  if (pgDump.status === 'missing') {
    throw new Error(
      `pg_dump not found or not working: ${deps.pgDump.file} (set MANQI_PG_DUMP to PostgreSQL ${pgDump.server_major} client tools or newer)`,
    );
  }
  if (pgDump.status === 'too_old') {
    throw new Error(
      `pg_dump ${pgDump.dump_major} is older than the PostgreSQL ${pgDump.server_major} server; install PostgreSQL ${pgDump.server_major} client tools or newer`,
    );
  }

  // Estimate: the latest backup, else the database itself (an overestimate: dumps compress).
  const latest = backupFiles(names)[0];
  const estimate = latest
    ? (await stat(path.join(backupDir, latest.name))).size
    : await databaseSize(db);
  const freeBytes = await (deps.freeBytes ?? statfsFreeBytes)(backupDir);
  const preflight = backupPreflight({
    free_bytes: freeBytes,
    estimate_bytes: estimate,
    reserve_gb: settings.reserve_gb,
  });
  if (!preflight.ok) throw new Error(preflight.message);

  const file = backupFileName(now);
  const target = path.join(backupDir, file);
  const temp = `${target}${BACKUP_TEMP_SUFFIX}`;
  const { dbname, env } = connection(deps.databaseUrl);
  try {
    await run(
      deps.pgDump.file,
      [
        ...deps.pgDump.args,
        '--format=custom',
        `--file=${temp}`,
        '--no-password',
        `--dbname=${dbname}`,
      ],
      { env: { ...process.env, ...env }, windowsHide: true, maxBuffer: 16 * 1024 * 1024 },
    );
    await rename(temp, target);
  } catch (err) {
    await rm(temp, { force: true });
    throw new Error(
      (err as { stderr?: unknown }).stderr !== undefined ? pgDumpFailure(err) : errorMessage(err),
      { cause: err },
    );
  }
  const size = (await stat(target)).size;

  // Retention only after this success (B-100 point 2): ManQI's own backup files only.
  const deleted: string[] = [];
  for (const name of backupsToDelete(await readNames(backupDir), settings.keep)) {
    await rm(path.join(backupDir, name), { force: true });
    deleted.push(name);
  }
  return { file, size_bytes: size, deleted };
}

/** Every active Admin is told once per failed or skipped run (B-100 point 6). */
export async function notifyBackupFailed(
  db: Db,
  now: Date,
  runId: string,
  reason: string,
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const admins = await trx
      .selectFrom('users')
      .select('id')
      .where('role', '=', 'admin')
      .where('disabled_at', 'is', null)
      .execute();
    await notify(trx, now, {
      user_ids: admins.map((a) => a.id),
      kind: 'backup_failed',
      site_id: null,
      entity_type: 'backup',
      entity_id: runId,
      params: { reason: reason.slice(0, 500) },
    });
  });
}

export type BackupLogger = {
  info: (obj: object, msg: string) => void;
  warn: (obj: object, msg: string) => void;
  error: (obj: object, msg: string) => void;
};

/**
 * One run of the job or a manual run, after `job_state` was claimed: reads the settings, takes
 * the backup and, when it fails or is skipped, notifies the admins and throws (the caller
 * records `failed`).
 */
export async function backupRun(
  deps: BackupDeps,
  now: Date,
  log: BackupLogger,
  runId: string = newId(),
): Promise<BackupResult> {
  const settings = await readBackupSettings(deps.db);
  try {
    const result = await takeBackup(deps, now, settings);
    log.info({ run_id: runId, ...result }, 'Database backup saved');
    return result;
  } catch (err) {
    const reason = errorMessage(err);
    log.error({ run_id: runId, err }, 'Database backup failed');
    try {
      await notifyBackupFailed(deps.db, now, runId, reason);
    } catch (notifyErr) {
      // E.g. `manqi backup` before `manqi migrate` added the notification kind.
      log.error(
        { run_id: runId, err: notifyErr },
        'Could not notify the admins of the failed backup',
      );
    }
    throw err;
  }
}

export type ManualBackup =
  | { status: 'succeeded'; result: BackupResult }
  | { status: 'failed'; error: string }
  | { status: 'running' };

/**
 * Marks a backup outside the schedule as running in the job's `job_state` row; false while
 * another run is in progress (B-100 point 5). In a transaction for *Back up now*, so the claim
 * and its audit event commit together.
 */
export function claimBackup(db: Db | Transaction<Database>, at: Date): Promise<boolean> {
  return claimJob(
    db,
    { name: BACKUP_JOB_NAME, runningTimeoutMs: BACKUP_RUNNING_TIMEOUT_MS },
    at,
    at,
  );
}

/** The run after a claim: takes the backup and records the result like the scheduler. */
export async function runClaimedBackup(
  deps: BackupDeps,
  startedAt: Date,
  now: () => Date,
  log: BackupLogger,
  runId: string = newId(),
): Promise<Exclude<ManualBackup, { status: 'running' }>> {
  try {
    const result = await backupRun(deps, startedAt, log, runId);
    await finishJob(deps.db, BACKUP_JOB_NAME, now(), null);
    return { status: 'succeeded', result };
  } catch (err) {
    await finishJob(deps.db, BACKUP_JOB_NAME, now(), err);
    return { status: 'failed', error: errorMessage(err) };
  }
}

/**
 * A backup outside the schedule (`manqi backup`): claims the job's `job_state` row unless a
 * run is in progress, then records the result like the scheduler.
 */
export async function backupNow(
  deps: BackupDeps,
  now: () => Date,
  log: BackupLogger,
): Promise<ManualBackup> {
  const startedAt = now();
  if (!(await claimBackup(deps.db, startedAt))) return { status: 'running' };
  return runClaimedBackup(deps, startedAt, now, log);
}

export type PreMigrationBackup =
  | { status: 'saved'; result: BackupResult }
  | { status: 'not_needed'; reason: 'new_database' | 'backups_off' };

/**
 * The backup before start-up migrations (B-101 a–c). Only for a database that already has
 * migrations applied, and not when backups are off. Throws when it cannot be taken,
 * so start-up stops before migrating. Writes no `job_state` and notifies nobody (the database
 * may not be migrated yet); the log and the exit code report it.
 */
export async function preMigrationBackup(
  deps: BackupDeps,
  now: Date,
  appliedMigrations: number,
): Promise<PreMigrationBackup> {
  if (appliedMigrations === 0) return { status: 'not_needed', reason: 'new_database' };
  const settings = await readBackupSettings(deps.db);
  if (!settings.enabled) return { status: 'not_needed', reason: 'backups_off' };
  return { status: 'saved', result: await takeBackup(deps, now, settings) };
}

export type BackupHealth = BackupReadiness & { enabled: boolean };

/**
 * The `backup` readiness check (B-100 point 7): reported only. `pg_dump` is run at most once
 * per `pgDumpTtlMs`, because load balancers probe every few seconds.
 */
export function createBackupHealth(
  db: Db,
  backup: Pick<BackupDeps, 'backupDir' | 'pgDump'>,
  pgDumpTtlMs = 5 * 60_000,
): (now: Date) => Promise<BackupHealth> {
  const deps = { db, backup };
  let cached: { at: number; status: PgDumpStatus } | null = null;
  return async (now) => {
    const settings = await readBackupSettings(deps.db);
    if (!settings.enabled) return { enabled: false, status: 'ok', reason: null };
    if (cached === null || now.getTime() - cached.at >= pgDumpTtlMs) {
      const check = await checkPgDump(deps.db, deps.backup.pgDump);
      cached = { at: now.getTime(), status: check.status };
    }
    const job = await deps.db
      .selectFrom('job_state')
      .select('last_status')
      .where('job_name', '=', BACKUP_JOB_NAME)
      .executeTakeFirst();
    const newest = (await listBackups(deps.backup.backupDir))[0];
    return {
      enabled: true,
      ...backupReadiness({
        enabled: true,
        pg_dump: cached.status,
        last_status: job?.last_status ?? null,
        last_success_at: newest?.at ?? null,
        now,
      }),
    };
  };
}

// --- The System page's Backups section (B-100 points 1, 4, 5, 7) -------------------------

export type BackupPageDeps = BackupDeps & {
  /** The server's time zone: the setting's `time` is in it (B-100 point 1). */
  timeZone: string;
};

/** Free bytes of the backup directory's disk, or null when it cannot be read (yet). */
async function freeBytesOrNull(deps: BackupDeps): Promise<number | null> {
  try {
    return await (deps.freeBytes ?? statfsFreeBytes)(deps.backupDir);
  } catch {
    return null;
  }
}

/** `GET /backups`: settings, directory, kept backups, last and next run, `pg_dump`. */
export async function backupStatus(deps: BackupPageDeps, now: Date): Promise<BackupStatus> {
  const settings = await readBackupSettings(deps.db);
  const backups: BackupFileInfo[] = [];
  for (const file of await listBackups(deps.backupDir)) {
    try {
      const { size } = await stat(path.join(deps.backupDir, file.name));
      backups.push({ name: file.name, at: file.at.toISOString(), size_bytes: size });
    } catch {
      // Removed by retention meanwhile.
    }
  }
  const job = await deps.db
    .selectFrom('job_state')
    .selectAll()
    .where('job_name', '=', BACKUP_JOB_NAME)
    .executeTakeFirst();
  const pgDump = await checkPgDump(deps.db, deps.pgDump);
  const next = backupNextRun({
    enabled: settings.enabled,
    time: settings.time,
    last_started_at: job?.last_started_at ?? null,
    now,
    timeZone: deps.timeZone,
  });
  return {
    settings,
    time_zone: deps.timeZone,
    backup_dir: deps.backupDir,
    free_bytes: await freeBytesOrNull(deps),
    total_bytes: backups.reduce((sum, b) => sum + b.size_bytes, 0),
    backups,
    last_run: job?.last_status
      ? {
          outcome: backupOutcome(job.last_status, job.last_error),
          started_at: job.last_started_at?.toISOString() ?? null,
          finished_at: job.last_finished_at?.toISOString() ?? null,
          error: job.last_error,
        }
      : null,
    next_run: next ? { at: next.at.toISOString(), due_now: next.due_now } : null,
    pg_dump: {
      status: pgDump.status,
      version: pgDump.dump_major,
      server_version: pgDump.server_major,
    },
    running: isRunning(job, now),
  };
}

function isRunning(
  job: { last_status: string | null; last_started_at: Date | null } | undefined,
  now: Date,
): boolean {
  return (
    job?.last_status === 'running' &&
    job.last_started_at !== null &&
    now.getTime() - job.last_started_at.getTime() < BACKUP_RUNNING_TIMEOUT_MS
  );
}

export type BackupAdminContext = { db: Db; now: Date; user: SessionUser };

/**
 * `PUT /backups/settings` (B-100 points 1, 2): saves the setting with a `settings.update` audit
 * event (old and new values) in the same transaction. Equal values change nothing and write no
 * event, so the request needs no `op_id`. Nothing is deleted here: a lower `keep` applies after
 * the next successful backup.
 */
export async function saveBackupSettings(
  ctx: BackupAdminContext,
  input: BackupSettings,
): Promise<BackupSettings> {
  return ctx.db.transaction().execute(async (trx) => {
    // Serializes two saves: the row exists from the first save on.
    await trx
      .selectFrom('settings')
      .select('setting_key')
      .where('setting_key', '=', BACKUP_SETTING_KEY)
      .forUpdate()
      .execute();
    const before = await readBackupSettings(trx);
    if (isDeepStrictEqual(before, input)) return before;
    const value = JSON.stringify(input);
    await trx
      .insertInto('settings')
      .values({ setting_key: BACKUP_SETTING_KEY, setting_value: value, updated_at: ctx.now })
      .onConflict((oc) =>
        oc.column('setting_key').doUpdateSet({ setting_value: value, updated_at: ctx.now }),
      )
      .execute();
    await audit(
      trx,
      { now: ctx.now, actor: userActor(ctx.user) },
      {
        action: 'settings.update',
        entity_type: 'setting',
        entity_id: BACKUP_SETTING_KEY,
        details: { before, after: input },
      },
    );
    return input;
  });
}

/**
 * *Back up now* (B-100 point 5): claims the run with its `backup.run` audit event in one
 * transaction, or refuses with `409 BACKUP_RUNNING`. The backup itself runs after the answer:
 * `done` ends with it (the route keeps it, so shutting down waits for the dump).
 */
export async function startBackup(
  ctx: BackupAdminContext,
  deps: BackupDeps,
  clock: () => Date,
  log: BackupLogger,
): Promise<{ id: string; done: Promise<unknown> }> {
  const runId = newId();
  const claimed = await ctx.db.transaction().execute(async (trx) => {
    if (!(await claimBackup(trx, ctx.now))) return false;
    await audit(
      trx,
      { now: ctx.now, actor: userActor(ctx.user) },
      { action: 'backup.run', entity_type: 'backup', entity_id: runId },
    );
    return true;
  });
  if (!claimed) {
    throw new AppError('BACKUP_RUNNING', 'A backup is already running. Wait until it has ended.');
  }
  return { id: runId, done: runClaimedBackup(deps, ctx.now, clock, log, runId) };
}
