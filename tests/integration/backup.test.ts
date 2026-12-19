// Database backups (PRD PLT-05, NFR-14; DECISIONS B-100, B-101): a real `pg_dump` of the test
// database, the free-space skip, no partial file after a failure, retention only after a
// success, an unusable `pg_dump`, the `backup_failed` notification once per failed run, the
// daily job's timing, the pre-migration backup and the reported-only readiness check.
//
// The real `pg_dump` is MANQI_PG_DUMP, else `pg_dump` on PATH (PostgreSQL 18 client tools or
// newer, as in production). Other `pg_dump` behavior comes from tests/helpers/fake-pg-dump.ts.

import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { backupJob } from '../../src/server/jobs/backup.ts';
import { createScheduler, type SchedulerLogger } from '../../src/server/jobs/scheduler.ts';
import {
  BACKUP_JOB_NAME,
  type BackupDeps,
  backupNow,
  type PgDumpCommand,
  preMigrationBackup,
} from '../../src/server/modules/backup/service.ts';
import { backupFileName, GB } from '../../src/shared/domain/backup.ts';
import { insertJobState, insertSetting } from '../factories.ts';
import { type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

const REAL_PG_DUMP: PgDumpCommand = { file: process.env.MANQI_PG_DUMP || 'pg_dump', args: [] };
const FAKE = path.resolve(import.meta.dirname, '../helpers/fake-pg-dump.ts');
const fakePgDump = (mode: 'old' | 'partial'): PgDumpCommand => ({
  file: process.execPath,
  args: [FAKE, mode],
});
const MISSING_PG_DUMP: PgDumpCommand = {
  file: path.join(os.tmpdir(), 'no-such-dir', 'pg_dump-missing.exe'),
  args: [],
};
const PLENTY = async () => 1000 * GB;

const quiet: SchedulerLogger = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };

let clock = new Date('2026-12-19T09:00:00.000Z');
let t: TestApp;
let admin: SignedIn;
let otherAdmin: SignedIn;
let disabledAdmin: SignedIn;
let manager: SignedIn;
let backupDir: string;

function deps(overrides: Partial<BackupDeps> = {}): BackupDeps {
  return {
    db: t.db,
    databaseUrl: t.databaseUrl,
    backupDir,
    pgDump: REAL_PG_DUMP,
    freeBytes: PLENTY,
    ...overrides,
  };
}

async function setBackupSettings(value: Record<string, unknown>): Promise<void> {
  await t.db.deleteFrom('settings').where('setting_key', '=', 'backup').execute();
  await insertSetting(t.db, { setting_key: 'backup', setting_value: JSON.stringify(value) });
}

async function jobState() {
  return t.db
    .selectFrom('job_state')
    .selectAll()
    .where('job_name', '=', BACKUP_JOB_NAME)
    .executeTakeFirst();
}

async function backupNotifications() {
  return t.db
    .selectFrom('notifications')
    .selectAll()
    .where('kind', '=', 'backup_failed')
    .orderBy('created_at')
    .orderBy('id')
    .execute();
}

/** An old-looking backup file (any content: only names and sizes matter to retention). */
async function oldBackup(iso: string): Promise<string> {
  const name = backupFileName(new Date(iso));
  await writeFile(path.join(backupDir, name), 'old backup');
  return name;
}

beforeAll(async () => {
  t = await createTestApp({ now: () => clock });
  admin = await signedIn(t.db, 'admin');
  otherAdmin = await signedIn(t.db, 'admin');
  disabledAdmin = await signedIn(t.db, 'admin', [], { disabled_at: new Date('2026-12-01') });
  manager = await signedIn(t.db, 'manager');
});
afterAll(() => t.close());

beforeEach(async () => {
  clock = new Date('2026-12-19T09:00:00.000Z');
  backupDir = await mkdtemp(path.join(os.tmpdir(), 'manqi-backups-'));
  await t.db.deleteFrom('job_state').execute();
  await t.db.deleteFrom('notifications').execute();
  await t.db.deleteFrom('settings').where('setting_key', '=', 'backup').execute();
  return () => rm(backupDir, { recursive: true, force: true });
});

describe('manual backup (manqi backup)', () => {
  test('a real pg_dump in custom format, recorded as succeeded', async () => {
    const outcome = await backupNow(deps(), () => clock, quiet);

    expect(outcome.status).toBe('succeeded');
    if (outcome.status !== 'succeeded') return;
    expect(outcome.result.file).toBe('manqi-20261219T090000000Z.dump');
    expect(await readdir(backupDir)).toEqual([outcome.result.file]);
    const bytes = await readFile(path.join(backupDir, outcome.result.file));
    // The custom format starts with the magic "PGDMP".
    expect(bytes.subarray(0, 5).toString()).toBe('PGDMP');
    expect(outcome.result.size_bytes).toBe(bytes.length);
    expect(await jobState()).toMatchObject({
      last_status: 'succeeded',
      last_started_at: clock,
      last_error: null,
    });
    expect(await backupNotifications()).toEqual([]);
  });

  test('skipped when free space would drop below the reserve: no file, failed, admins told', async () => {
    await setBackupSettings({ reserve_gb: 2 });
    const outcome = await backupNow(deps({ freeBytes: async () => GB }), () => clock, quiet);

    expect(outcome).toEqual({
      status: 'failed',
      error: expect.stringMatching(/^not enough free space: needs .+ GB, has 1\.0 GB$/),
    });
    expect(await readdir(backupDir)).toEqual([]);
    expect(await jobState()).toMatchObject({
      last_status: 'failed',
      last_error: expect.stringContaining('not enough free space'),
    });
    expect((await backupNotifications()).map((n) => n.user_id).sort()).toEqual(
      [admin.user.id, otherAdmin.user.id].sort(),
    );
  });

  test('the estimate is the latest backup: a large one needs more room', async () => {
    const name = await oldBackup('2026-12-18T02:00:00Z');
    await writeFile(path.join(backupDir, name), Buffer.alloc(2048));
    // 2 GB reserve + 2 KB estimate: 2 GB + 1 KB free is not enough.
    const outcome = await backupNow(
      deps({ freeBytes: async () => 2 * GB + 1024 }),
      () => clock,
      quiet,
    );
    expect(outcome.status).toBe('failed');
  });

  test('a pg_dump that fails mid-way leaves no partial file and deletes nothing', async () => {
    const old = await oldBackup('2026-12-18T02:00:00Z');
    await setBackupSettings({ keep: 1 });
    const outcome = await backupNow(deps({ pgDump: fakePgDump('partial') }), () => clock, quiet);

    expect(outcome).toEqual({
      status: 'failed',
      error:
        'pg_dump failed: pg_dump: error: could not write to output file: No space left on device',
    });
    expect(await readdir(backupDir)).toEqual([old]);
    expect((await jobState())?.last_status).toBe('failed');
  });

  test('a temporary file left by an interrupted run is removed by the next run', async () => {
    const leftover = `${backupFileName(new Date('2026-12-18T02:00:00Z'))}.tmp`;
    await writeFile(path.join(backupDir, leftover), 'PGDMP interrupted');
    const outcome = await backupNow(deps(), () => clock, quiet);
    expect(outcome.status).toBe('succeeded');
    expect(await readdir(backupDir)).not.toContain(leftover);
  });

  test('retention runs only after a success, keeps the newest `keep`, never other files', async () => {
    const olds = [];
    for (const day of ['13', '14', '15', '16', '17', '18']) {
      olds.push(await oldBackup(`2026-12-${day}T02:00:00Z`));
    }
    await writeFile(path.join(backupDir, 'my-own-copy.dump'), 'keep me');
    await setBackupSettings({ keep: 3 });

    // A skipped run deletes nothing.
    await backupNow(deps({ freeBytes: async () => 0 }), () => clock, quiet);
    expect((await readdir(backupDir)).sort()).toEqual([...olds, 'my-own-copy.dump'].sort());

    const outcome = await backupNow(deps(), () => clock, quiet);
    expect(outcome.status).toBe('succeeded');
    if (outcome.status !== 'succeeded') return;
    expect(outcome.result.deleted).toEqual([olds[3], olds[2], olds[1], olds[0]]);
    expect((await readdir(backupDir)).sort()).toEqual(
      [olds[4], olds[5], outcome.result.file, 'my-own-copy.dump'].sort(),
    );
  });

  test('a missing pg_dump fails the run with a clear reason', async () => {
    const outcome = await backupNow(deps({ pgDump: MISSING_PG_DUMP }), () => clock, quiet);
    expect(outcome).toEqual({
      status: 'failed',
      error: expect.stringMatching(/^pg_dump not found or not working: .*pg_dump-missing\.exe/),
    });
    expect(await readdir(backupDir)).toEqual([]);
  });

  test('a pg_dump older than the server fails the run', async () => {
    const outcome = await backupNow(deps({ pgDump: fakePgDump('old') }), () => clock, quiet);
    expect(outcome).toEqual({
      status: 'failed',
      error: expect.stringMatching(/^pg_dump 16 is older than the PostgreSQL \d+ server/),
    });
    expect(await readdir(backupDir)).toEqual([]);
  });

  test('a run in progress blocks a second one; one marked running for over 6 h does not', async () => {
    await insertJobState(t.db, {
      job_name: BACKUP_JOB_NAME,
      last_status: 'running',
      last_started_at: new Date(clock.getTime() - 3600_000),
      last_finished_at: null,
    });
    expect(await backupNow(deps(), () => clock, quiet)).toEqual({ status: 'running' });
    expect(await readdir(backupDir)).toEqual([]);

    await t.db
      .updateTable('job_state')
      .set({ last_started_at: new Date(clock.getTime() - 6 * 3600_000 - 1) })
      .where('job_name', '=', BACKUP_JOB_NAME)
      .execute();
    expect((await backupNow(deps(), () => clock, quiet)).status).toBe('succeeded');
  });
});

describe('backup_failed notification (B-100 point 6)', () => {
  test('every active Admin once per failed run; not disabled Admins or Managers', async () => {
    await backupNow(deps({ pgDump: MISSING_PG_DUMP }), () => clock, quiet);
    clock = new Date('2026-12-19T09:05:00.000Z');
    await backupNow(deps({ freeBytes: async () => 0 }), () => clock, quiet);

    const sent = await backupNotifications();
    expect(sent).toHaveLength(4);
    const recipients = new Set(sent.map((n) => n.user_id));
    expect(recipients).toEqual(new Set([admin.user.id, otherAdmin.user.id]));
    expect(recipients.has(disabledAdmin.user.id)).toBe(false);
    expect(recipients.has(manager.user.id)).toBe(false);
    // One run, one entity: each admin has one notification per run.
    const runs = new Set(sent.map((n) => n.entity_id));
    expect(runs.size).toBe(2);
    expect(sent[0]).toMatchObject({
      site_id: null,
      entity_type: 'backup',
      params: { reason: expect.stringContaining('pg_dump not found') },
    });

    // The admin sees it in the bell; it opens the admin page.
    const list = await t.app.inject({
      method: 'GET',
      url: '/api/v1/notifications',
      headers: admin.headers,
    });
    expect(list.statusCode).toBe(200);
    expect(list.json().items.map((n: { kind: string }) => n.kind)).toEqual([
      'backup_failed',
      'backup_failed',
    ]);
  });

  test('a successful run notifies nobody', async () => {
    expect((await backupNow(deps(), () => clock, quiet)).status).toBe('succeeded');
    expect(await backupNotifications()).toEqual([]);
  });
});

describe('the backup.daily job (B-101 d)', () => {
  function scheduler(overrides: Partial<BackupDeps> = {}) {
    return createScheduler({
      db: t.db,
      jobs: [backupJob(deps(overrides), 'UTC')],
      now: () => clock,
    });
  }

  test('runs at the first tick, then once a day at the set time', async () => {
    await setBackupSettings({ time: '02:00' });
    // Skipped runs are fast and still recorded: enough to see when the job runs.
    const s = scheduler({ freeBytes: async () => 0 });

    await s.tick(quiet);
    expect(await jobState()).toMatchObject({ last_status: 'failed', last_started_at: clock });
    expect(await backupNotifications()).toHaveLength(2);

    // Later the same day: not again (a failed run waits for the next day, B-100 point 6).
    clock = new Date('2026-12-20T01:59:00.000Z');
    await s.tick(quiet);
    expect((await jobState())?.last_started_at).toEqual(new Date('2026-12-19T09:00:00.000Z'));

    clock = new Date('2026-12-20T02:00:30.000Z');
    await s.tick(quiet);
    expect((await jobState())?.last_started_at).toEqual(clock);
    expect(await backupNotifications()).toHaveLength(4);
  });

  test('a successful scheduled run saves a backup and records succeeded', async () => {
    await scheduler().tick(quiet);
    expect(await jobState()).toMatchObject({ last_status: 'succeeded', last_error: null });
    expect(await readdir(backupDir)).toEqual(['manqi-20261219T090000000Z.dump']);
  });

  test('a run missed while stopped runs once at the next start', async () => {
    await insertJobState(t.db, {
      job_name: BACKUP_JOB_NAME,
      last_status: 'succeeded',
      last_started_at: new Date('2026-12-17T02:00:00.000Z'),
    });
    const s = scheduler({ freeBytes: async () => 0 });
    await s.tick(quiet);
    expect((await jobState())?.last_started_at).toEqual(clock);
    clock = new Date('2026-12-19T09:30:00.000Z');
    await s.tick(quiet);
    expect((await jobState())?.last_started_at).toEqual(new Date('2026-12-19T09:00:00.000Z'));
  });

  test('never runs while backups are off', async () => {
    await setBackupSettings({ enabled: false });
    await scheduler().tick(quiet);
    expect(await jobState()).toBeUndefined();
    expect(await readdir(backupDir)).toEqual([]);
  });
});

describe('pre-migration backup (B-101 a–c)', () => {
  test('saved for a database with applied migrations', async () => {
    const saved = await preMigrationBackup(deps(), clock, 22);
    expect(saved).toMatchObject({ status: 'saved', result: { file: backupFileName(clock) } });
    expect(await readdir(backupDir)).toEqual([backupFileName(clock)]);
    // No job_state, no notification: the start-up log reports it.
    expect(await jobState()).toBeUndefined();
  });

  test('not needed for a new database or with backups off', async () => {
    expect(await preMigrationBackup(deps(), clock, 0)).toEqual({
      status: 'not_needed',
      reason: 'new_database',
    });
    await setBackupSettings({ enabled: false });
    expect(await preMigrationBackup(deps(), clock, 22)).toEqual({
      status: 'not_needed',
      reason: 'backups_off',
    });
    expect(await readdir(backupDir)).toEqual([]);
  });

  test('throws when it cannot be taken, so start-up stops; nobody is notified', async () => {
    await expect(preMigrationBackup(deps({ pgDump: MISSING_PG_DUMP }), clock, 22)).rejects.toThrow(
      /pg_dump not found/,
    );
    await expect(preMigrationBackup(deps({ freeBytes: async () => 0 }), clock, 22)).rejects.toThrow(
      /not enough free space/,
    );
    expect(await backupNotifications()).toEqual([]);
  });
});

describe('/health/ready backup check (B-100 point 7)', () => {
  let h: TestApp;
  let hDir: string;
  let hClock = new Date('2026-12-19T09:00:00.000Z');
  let pgDump: PgDumpCommand = REAL_PG_DUMP;

  beforeAll(async () => {
    hDir = await mkdtemp(path.join(os.tmpdir(), 'manqi-health-backups-'));
    h = await createTestApp({
      now: () => hClock,
      backup: {
        backupDir: hDir,
        // Read at each check, so tests can swap pg_dump.
        get pgDump() {
          return pgDump;
        },
      },
    });
  });
  afterAll(async () => {
    await h.close();
    await rm(hDir, { recursive: true, force: true });
  });

  async function ready() {
    const res = await h.app.inject({ method: 'GET', url: '/health/ready' });
    return { code: res.statusCode, body: res.json() };
  }

  // In time order: the pg_dump result is cached for 5 minutes.
  test('error without any backup, but the instance stays ready', async () => {
    const { code, body } = await ready();
    expect(code).toBe(200);
    expect(body.status).toBe('ready');
    expect(body.checks.backup).toEqual({ status: 'error', enabled: true });
  });

  test('ok with a backup from the last 26 h; error after a failed run', async () => {
    await writeFile(path.join(hDir, backupFileName(new Date('2026-12-19T08:00:00Z'))), 'PGDMP');
    expect((await ready()).body.checks.backup).toEqual({ status: 'ok', enabled: true });

    await insertJobState(h.db, { job_name: BACKUP_JOB_NAME, last_status: 'failed' });
    const { code, body } = await ready();
    expect(body.checks.backup).toEqual({ status: 'error', enabled: true });
    expect(code).toBe(200);
    await h.db.deleteFrom('job_state').execute();
  });

  test('error once the newest backup is older than 26 h', async () => {
    hClock = new Date('2026-12-20T10:00:00.000Z');
    expect((await ready()).body.checks.backup.status).toBe('ok');
    hClock = new Date('2026-12-20T10:00:00.001Z');
    expect((await ready()).body.checks.backup.status).toBe('error');
  });

  test('always ok while backups are off, even without pg_dump', async () => {
    await insertSetting(h.db, {
      setting_key: 'backup',
      setting_value: JSON.stringify({ enabled: false }),
    });
    pgDump = MISSING_PG_DUMP;
    hClock = new Date('2026-12-20T10:06:00.000Z');
    expect((await ready()).body.checks.backup).toEqual({ status: 'ok', enabled: false });
    await h.db.deleteFrom('settings').where('setting_key', '=', 'backup').execute();
  });

  test('error without a usable pg_dump, even with a recent backup', async () => {
    await writeFile(path.join(hDir, backupFileName(new Date('2026-12-20T10:00:00Z'))), 'PGDMP');
    const { code, body } = await ready();
    expect(body.checks.backup).toEqual({ status: 'error', enabled: true });
    expect(code).toBe(200);
  });
});
