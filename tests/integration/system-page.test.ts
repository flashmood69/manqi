// The admin's System page (M14; DECISIONS B-100 points 1, 4, 5, 7): `GET /system/status`,
// `GET /backups`, `PUT /backups/settings` and `POST /backups/run` (Back up now). Admins only;
// the access net (access.test.ts) also checks every role and the audit events.

import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { BACKUP_JOB_NAME, type PgDumpCommand } from '../../src/server/modules/backup/service.ts';
import { backupFileName, GB } from '../../src/shared/domain/backup.ts';
import type { BackupStatus } from '../../src/shared/schemas/backup.ts';
import type { SystemStatus } from '../../src/shared/schemas/system.ts';
import { insertFile, insertJobState } from '../factories.ts';
import { type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

const REAL_PG_DUMP: PgDumpCommand = { file: process.env.MANQI_PG_DUMP || 'pg_dump', args: [] };

let clock = new Date('2026-12-19T09:00:00.000Z');
let t: TestApp;
let backupDir: string;
let freeBytes = 1000 * GB;
let admin: SignedIn;
let manager: SignedIn;

beforeAll(async () => {
  backupDir = await mkdtemp(path.join(os.tmpdir(), 'manqi-system-page-'));
  t = await createTestApp({
    now: () => clock,
    timeZone: 'Europe/Rome',
    backup: { backupDir, pgDump: REAL_PG_DUMP, freeBytes: async () => freeBytes },
  });
  admin = await signedIn(t.db, 'admin');
  manager = await signedIn(t.db, 'manager');
});
afterAll(async () => {
  await t.close();
  await rm(backupDir, { recursive: true, force: true });
});

beforeEach(async () => {
  clock = new Date('2026-12-19T09:00:00.000Z');
  freeBytes = 1000 * GB;
  await t.db.deleteFrom('job_state').execute();
  await t.db.deleteFrom('audit_events').execute();
  await t.db.deleteFrom('settings').where('setting_key', '=', 'backup').execute();
  for (const name of await readdir(backupDir)) await rm(path.join(backupDir, name));
});

function get(url: string, who: SignedIn = admin) {
  return t.app.inject({ method: 'GET', url: `/api/v1${url}`, headers: who.headers });
}

function send(method: 'PUT' | 'POST', url: string, payload: object = {}, who = admin) {
  return t.app.inject({ method, url: `/api/v1${url}`, headers: who.headers, payload });
}

async function auditActions(): Promise<string[]> {
  const rows = await t.db.selectFrom('audit_events').select('action').orderBy('id').execute();
  return rows.map((r) => r.action);
}

async function oldBackup(iso: string, bytes = 10): Promise<string> {
  const name = backupFileName(new Date(iso));
  await writeFile(path.join(backupDir, name), Buffer.alloc(bytes));
  return name;
}

/** Waits until the run *Back up now* started has ended. */
async function backupEnded(): Promise<string | null> {
  for (let i = 0; i < 400; i++) {
    const row = await t.db
      .selectFrom('job_state')
      .select('last_status')
      .where('job_name', '=', BACKUP_JOB_NAME)
      .executeTakeFirst();
    if (row && row.last_status !== 'running') return row.last_status;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('the backup did not end within 20 s');
}

const SETTINGS = { enabled: true, time: '03:30', keep: 5, reserve_gb: 4 };

test('the version shown is the newest one in the release notes', async () => {
  const pkg = JSON.parse(await readFile(path.resolve('package.json'), 'utf8')) as {
    version: string;
  };
  const notes = await readFile(path.resolve('docs/RELEASE_NOTES.md'), 'utf8');
  // Fails when a release gets its notes but not its version: `npm version <version>
  // --no-git-tag-version` sets it.
  expect(pkg.version).toBe(/^## (\S+)/m.exec(notes)?.[1]);
});

describe('GET /system/status', () => {
  test('version, migration level, PostgreSQL, data directory, MQTT, scheduler and jobs', async () => {
    await insertFile(t.db, { size_bytes: 1500 });
    await insertFile(t.db, { size_bytes: 500 });
    await insertJobState(t.db, {
      job_name: 'pm.generate',
      last_status: 'failed',
      last_error: 'boom',
    });

    const res = await get('/system/status');
    expect(res.statusCode).toBe(200);
    const body = res.json<SystemStatus>();
    const pkg = JSON.parse(await readFile(path.resolve('package.json'), 'utf8')) as {
      version: string;
    };
    expect(body).toMatchObject({
      version: pkg.version,
      migrations: { latest: '0026_more_locales', pending: 0 },
      time_zone: 'Europe/Rome',
      data_dir: { path: t.dataDir, files_count: 2, files_bytes: 2000 },
      mqtt: 'off',
      scheduler_last_tick_at: '2026-11-14T10:00:00.000Z',
      jobs: [
        {
          name: 'pm.generate',
          last_status: 'failed',
          last_error: 'boom',
          last_started_at: '2026-11-14T10:00:00.000Z',
        },
      ],
    });
    expect(body.postgres_version).toMatch(/^\d+\.\d+/);
    expect(body.data_dir.disk_free_bytes).toBeGreaterThan(0);
    expect(body.data_dir.disk_total_bytes).toBeGreaterThanOrEqual(
      body.data_dir.disk_free_bytes as number,
    );
    await t.db.deleteFrom('files').execute();
  });

  test('Admins only', async () => {
    expect((await get('/system/status', manager)).statusCode).toBe(403);
  });
});

describe('GET /backups', () => {
  test('defaults, the kept backups newest first, the directory and its free space', async () => {
    await oldBackup('2026-12-17T01:00:00Z', 100);
    await oldBackup('2026-12-18T01:00:00Z', 300);
    await writeFile(path.join(backupDir, 'notes.txt'), 'not a backup');

    const res = await get('/backups');
    expect(res.statusCode).toBe(200);
    expect(res.json<BackupStatus>()).toEqual({
      settings: { enabled: true, time: '02:00', keep: 7, reserve_gb: 2 },
      time_zone: 'Europe/Rome',
      backup_dir: backupDir,
      free_bytes: 1000 * GB,
      total_bytes: 400,
      backups: [
        { name: 'manqi-20261218T010000000Z.dump', at: '2026-12-18T01:00:00.000Z', size_bytes: 300 },
        { name: 'manqi-20261217T010000000Z.dump', at: '2026-12-17T01:00:00.000Z', size_bytes: 100 },
      ],
      last_run: null,
      // Never run: due at the next tick; then daily at 02:00 Rome time.
      next_run: { at: '2026-12-20T01:00:00.000Z', due_now: true },
      pg_dump: { status: 'ok', version: expect.any(Number), server_version: expect.any(Number) },
      running: false,
    });
  });

  test('the last run: succeeded, failed or skipped with its reason; running', async () => {
    await insertJobState(t.db, {
      job_name: BACKUP_JOB_NAME,
      last_started_at: new Date('2026-12-19T01:00:00Z'),
      last_finished_at: new Date('2026-12-19T01:00:04Z'),
      last_status: 'failed',
      last_error: 'not enough free space: needs 3.0 GB, has 1.0 GB',
    });
    const skipped = (await get('/backups')).json<BackupStatus>();
    expect(skipped.last_run).toEqual({
      outcome: 'skipped',
      started_at: '2026-12-19T01:00:00.000Z',
      finished_at: '2026-12-19T01:00:04.000Z',
      error: 'not enough free space: needs 3.0 GB, has 1.0 GB',
    });
    expect(skipped.next_run).toEqual({ at: '2026-12-20T01:00:00.000Z', due_now: false });

    await t.db
      .updateTable('job_state')
      .set({ last_error: 'pg_dump failed: connection refused' })
      .execute();
    expect((await get('/backups')).json<BackupStatus>().last_run?.outcome).toBe('failed');

    await t.db
      .updateTable('job_state')
      .set({ last_status: 'running', last_error: null, last_started_at: clock })
      .execute();
    const running = (await get('/backups')).json<BackupStatus>();
    expect(running.running).toBe(true);
    expect(running.last_run?.outcome).toBe('running');
  });

  test('no next run while backups are off', async () => {
    await send('PUT', '/backups/settings', { ...SETTINGS, enabled: false });
    expect((await get('/backups')).json<BackupStatus>().next_run).toBeNull();
  });

  test('Admins only', async () => {
    expect((await get('/backups', manager)).statusCode).toBe(403);
  });
});

describe('PUT /backups/settings (B-100 points 1, 2)', () => {
  test('saves the four values with one settings.update event (old and new values)', async () => {
    const res = await send('PUT', '/backups/settings', SETTINGS);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(SETTINGS);
    expect((await get('/backups')).json<BackupStatus>().settings).toEqual(SETTINGS);

    const events = await t.db.selectFrom('audit_events').selectAll().execute();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      action: 'settings.update',
      actor_type: 'user',
      actor_id: admin.user.id,
      entity_type: 'setting',
      entity_id: 'backup',
      site_id: null,
      occurred_at: clock,
      details: {
        before: { enabled: true, time: '02:00', keep: 7, reserve_gb: 2 },
        after: SETTINGS,
      },
    });
  });

  test('saving the same values again changes nothing and writes no event', async () => {
    await send('PUT', '/backups/settings', SETTINGS);
    const again = await send('PUT', '/backups/settings', SETTINGS);
    expect(again.statusCode).toBe(200);
    expect(await auditActions()).toEqual(['settings.update']);
    // The defaults, saved while there is no row yet: nothing to change either.
    await t.db.deleteFrom('settings').where('setting_key', '=', 'backup').execute();
    await send('PUT', '/backups/settings', {
      enabled: true,
      time: '02:00',
      keep: 7,
      reserve_gb: 2,
    });
    expect(await auditActions()).toEqual(['settings.update']);
  });

  test('lowering backups to keep deletes nothing now (B-100 point 2)', async () => {
    for (const day of ['15', '16', '17', '18']) await oldBackup(`2026-12-${day}T01:00:00Z`);
    await send('PUT', '/backups/settings', { ...SETTINGS, keep: 1 });
    expect(await readdir(backupDir)).toHaveLength(4);
  });

  test('values outside the ranges are refused and nothing is saved', async () => {
    for (const bad of [
      { ...SETTINGS, time: '24:00' },
      { ...SETTINGS, time: '3:30' },
      { ...SETTINGS, keep: 0 },
      { ...SETTINGS, keep: 31 },
      { ...SETTINGS, reserve_gb: 0 },
      { ...SETTINGS, reserve_gb: 1001 },
      { ...SETTINGS, keep: 2.5 },
      { enabled: true, time: '02:00', keep: 7 },
      { ...SETTINGS, extra: 1 },
    ]) {
      const res = await send('PUT', '/backups/settings', bad);
      expect(res.statusCode, JSON.stringify(bad)).toBe(400);
      expect(res.json().error.code).toBe('VALIDATION_FAILED');
    }
    expect(await auditActions()).toEqual([]);
    expect((await get('/backups')).json<BackupStatus>().settings.keep).toBe(7);
  });

  test('Admins only', async () => {
    const res = await send('PUT', '/backups/settings', SETTINGS, manager);
    expect(res.statusCode).toBe(403);
    expect(await auditActions()).toEqual([]);
  });
});

describe('POST /backups/run: Back up now (B-100 point 5)', () => {
  test('answers 202 at once, audits backup.run and saves a backup in the background', async () => {
    const res = await send('POST', '/backups/run');
    expect(res.statusCode).toBe(202);
    const { id } = res.json<{ id: string }>();

    const events = await t.db.selectFrom('audit_events').selectAll().execute();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      action: 'backup.run',
      actor_id: admin.user.id,
      entity_type: 'backup',
      entity_id: id,
      site_id: null,
    });

    expect(await backupEnded()).toBe('succeeded');
    const status = (await get('/backups')).json<BackupStatus>();
    expect(status.backups.map((b) => b.name)).toEqual([backupFileName(clock)]);
    expect(status.last_run?.outcome).toBe('succeeded');
    expect(status.running).toBe(false);
  });

  test('a skipped run is shown with its reason, and the admins are told', async () => {
    freeBytes = 0;
    expect((await send('POST', '/backups/run')).statusCode).toBe(202);
    expect(await backupEnded()).toBe('failed');
    const status = (await get('/backups')).json<BackupStatus>();
    expect(status.last_run).toMatchObject({
      outcome: 'skipped',
      error: expect.stringMatching(/^not enough free space/),
    });
    const told = await t.db
      .selectFrom('notifications')
      .select('user_id')
      .where('kind', '=', 'backup_failed')
      .execute();
    expect(told.map((n) => n.user_id)).toContain(admin.user.id);
  });

  test('while a backup runs, a second request gets 409 BACKUP_RUNNING and audits nothing', async () => {
    await insertJobState(t.db, {
      job_name: BACKUP_JOB_NAME,
      last_status: 'running',
      last_started_at: new Date(clock.getTime() - 60_000),
      last_finished_at: null,
    });
    const res = await send('POST', '/backups/run');
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('BACKUP_RUNNING');
    expect(await auditActions()).toEqual([]);
    expect(await readdir(backupDir)).toEqual([]);
  });

  test('Admins only', async () => {
    const res = await send('POST', '/backups/run', {}, manager);
    expect(res.statusCode).toBe(403);
    expect(await auditActions()).toEqual([]);
    expect(await t.db.selectFrom('job_state').selectAll().execute()).toEqual([]);
  });
});
