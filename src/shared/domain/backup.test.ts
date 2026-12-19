import { describe, expect, test } from 'vitest';
import {
  BACKUP_MAX_AGE_MS,
  BACKUP_TIME,
  type BackupReadinessInput,
  backupDueIfStartedBefore,
  backupFileInstant,
  backupFileName,
  backupFiles,
  backupNextRun,
  backupOutcome,
  backupPreflight,
  backupReadiness,
  backupsToDelete,
  formatBytes,
  GB,
  isBackupTempFile,
  lastScheduledRun,
  nextScheduledRun,
  parsePgDumpVersion,
  pgDumpStatus,
  serverMajorVersion,
} from './backup.ts';

const at = (iso: string) => new Date(iso);

describe('backup file names', () => {
  test('a name holds the UTC start instant to the millisecond and reads back', () => {
    const start = at('2026-12-19T02:00:00.123Z');
    expect(backupFileName(start)).toBe('manqi-20261219T020000123Z.dump');
    expect(backupFileInstant('manqi-20261219T020000123Z.dump')).toEqual(start);
  });

  test('other files are not backups', () => {
    for (const name of [
      'notes.txt',
      'manqi-20261219T020000123Z.dump.tmp',
      'manqi-20261219T020000Z.dump',
      'xmanqi-20261219T020000123Z.dump',
      'manqi-20261319T020000123Z.dump', // month 13
      'manqi-20260230T020000123Z.dump', // 30 February
    ]) {
      expect(backupFileInstant(name), name).toBeNull();
    }
  });

  test('temporary files of interrupted runs are recognized, nothing else', () => {
    expect(isBackupTempFile('manqi-20261219T020000123Z.dump.tmp')).toBe(true);
    expect(isBackupTempFile('manqi-20261219T020000123Z.dump')).toBe(false);
    expect(isBackupTempFile('other.tmp')).toBe(false);
  });

  test('backups are listed newest first, other files left out', () => {
    expect(
      backupFiles([
        'manqi-20261217T020000000Z.dump',
        'readme.txt',
        'manqi-20261219T020000000Z.dump',
        'manqi-20261218T020000000Z.dump',
      ]),
    ).toEqual([
      { name: 'manqi-20261219T020000000Z.dump', at: at('2026-12-19T02:00:00Z') },
      { name: 'manqi-20261218T020000000Z.dump', at: at('2026-12-18T02:00:00Z') },
      { name: 'manqi-20261217T020000000Z.dump', at: at('2026-12-17T02:00:00Z') },
    ]);
  });
});

describe('retention (PLT-05, B-100 point 2)', () => {
  const names = [
    'manqi-20261215T020000000Z.dump',
    'manqi-20261219T020000000Z.dump',
    'manqi-20261216T020000000Z.dump',
    'manqi-20261218T020000000Z.dump',
    'manqi-20261217T020000000Z.dump',
    'my-own-copy.dump',
    'manqi-20261220T020000000Z.dump.tmp',
  ];

  test('keeps the newest `keep` backups and returns the older ones', () => {
    expect(backupsToDelete(names, 3)).toEqual([
      'manqi-20261216T020000000Z.dump',
      'manqi-20261215T020000000Z.dump',
    ]);
  });

  test('nothing to delete when there are no more than `keep`', () => {
    expect(backupsToDelete(names, 5)).toEqual([]);
    expect(backupsToDelete(names, 30)).toEqual([]);
    expect(backupsToDelete([], 7)).toEqual([]);
  });

  test('never deletes files that are not ManQI backups', () => {
    expect(backupsToDelete(names, 1)).not.toContain('my-own-copy.dump');
    expect(backupsToDelete(names, 1)).not.toContain('manqi-20261220T020000000Z.dump.tmp');
  });

  test('always keeps at least the newest backup', () => {
    expect(backupsToDelete(names, 0)).toHaveLength(4);
    expect(backupsToDelete(names, 0)).not.toContain('manqi-20261219T020000000Z.dump');
  });
});

describe('free-space pre-flight (B-100 point 3)', () => {
  test('runs when free space minus the estimate stays at or above the reserve', () => {
    expect(backupPreflight({ free_bytes: 3 * GB, estimate_bytes: GB, reserve_gb: 2 })).toEqual({
      ok: true,
    });
    expect(backupPreflight({ free_bytes: 10 * GB, estimate_bytes: 0, reserve_gb: 2 }).ok).toBe(
      true,
    );
  });

  test('skips when the backup would leave less than the reserve, saying how much', () => {
    expect(backupPreflight({ free_bytes: 3 * GB - 1, estimate_bytes: GB, reserve_gb: 2 })).toEqual({
      ok: false,
      needed_bytes: 3 * GB,
      free_bytes: 3 * GB - 1,
      message: 'not enough free space: needs 3.0 GB, has 3.0 GB',
    });
    const result = backupPreflight({
      free_bytes: 1.5 * GB,
      estimate_bytes: 300 * 1024 ** 2,
      reserve_gb: 2,
    });
    expect(result).toMatchObject({
      ok: false,
      message: 'not enough free space: needs 2.3 GB, has 1.5 GB',
    });
  });

  test('bytes are shown in binary units', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1023)).toBe('1023 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(5 * 1024 ** 2)).toBe('5.0 MB');
    expect(formatBytes(2 * 1024 ** 4)).toBe('2.0 TB');
    expect(formatBytes(2048 * 1024 ** 4)).toBe('2048.0 TB');
  });
});

describe('daily schedule (B-100 point 1, B-101 d)', () => {
  test('the time format is HH:MM, 00:00–23:59', () => {
    for (const ok of ['00:00', '02:00', '23:59', '19:30'])
      expect(BACKUP_TIME.test(ok), ok).toBe(true);
    for (const bad of ['24:00', '2:00', '02:60', '02:00:00', ''])
      expect(BACKUP_TIME.test(bad), bad).toBe(false);
  });

  test('the last scheduled run is today once the time has passed, else yesterday', () => {
    expect(lastScheduledRun(at('2026-12-19T09:00:00Z'), '02:00', 'UTC')).toEqual(
      at('2026-12-19T02:00:00Z'),
    );
    expect(lastScheduledRun(at('2026-12-19T02:00:00Z'), '02:00', 'UTC')).toEqual(
      at('2026-12-19T02:00:00Z'),
    );
    expect(lastScheduledRun(at('2026-12-19T01:59:59Z'), '02:00', 'UTC')).toEqual(
      at('2026-12-18T02:00:00Z'),
    );
  });

  test('the time is the wall clock of the server time zone', () => {
    // Rome is UTC+1 in winter, UTC+2 in summer.
    expect(lastScheduledRun(at('2026-12-19T09:00:00Z'), '02:00', 'Europe/Rome')).toEqual(
      at('2026-12-19T01:00:00Z'),
    );
    expect(lastScheduledRun(at('2026-07-19T09:00:00Z'), '02:00', 'Europe/Rome')).toEqual(
      at('2026-07-19T00:00:00Z'),
    );
    // 00:30 in Rome on 19 December is still 18 December in UTC: yesterday is the 18th in Rome.
    expect(lastScheduledRun(at('2026-12-18T23:30:00Z'), '23:00', 'Europe/Rome')).toEqual(
      at('2026-12-18T22:00:00Z'),
    );
    expect(lastScheduledRun(at('2026-12-18T21:30:00Z'), '23:00', 'Europe/Rome')).toEqual(
      at('2026-12-17T22:00:00Z'),
    );
  });

  test('DST: a skipped time runs just after the gap, a repeated one once', () => {
    // 29 March 2026 in Rome: 02:00 → 03:00. 02:30 does not exist; it runs at 03:30 CEST.
    expect(lastScheduledRun(at('2026-03-29T10:00:00Z'), '02:30', 'Europe/Rome')).toEqual(
      at('2026-03-29T01:30:00Z'),
    );
    // 25 October 2026: 03:00 → 02:00. 02:30 happens twice; one of them is chosen.
    const autumn = lastScheduledRun(at('2026-10-25T10:00:00Z'), '02:30', 'Europe/Rome');
    expect([at('2026-10-25T00:30:00Z'), at('2026-10-25T01:30:00Z')]).toContainEqual(autumn);
  });

  test('due when the last start was before the last scheduled time; never when off', () => {
    const on = { enabled: true, time: '02:00' };
    expect(backupDueIfStartedBefore(at('2026-12-19T09:00:00Z'), on, 'UTC')).toEqual(
      at('2026-12-19T01:59:59.999Z'),
    );
    const off = { enabled: false, time: '02:00' };
    expect(backupDueIfStartedBefore(at('2026-12-19T09:00:00Z'), off, 'UTC')).toBeNull();
  });
});

describe('pg_dump version (ARCHITECTURE §6.4)', () => {
  test('reads the major version from pg_dump --version', () => {
    expect(parsePgDumpVersion('pg_dump (PostgreSQL) 18.7\n')).toBe(18);
    expect(parsePgDumpVersion('pg_dump (PostgreSQL) 18.7 (Debian 18.7-1.pgdg130+1)')).toBe(18);
    expect(parsePgDumpVersion('pg_dump (PostgreSQL) 19beta1')).toBe(19);
    expect(parsePgDumpVersion('something else')).toBeNull();
  });

  test('server_version_num gives the major version', () => {
    expect(serverMajorVersion(180007)).toBe(18);
    expect(serverMajorVersion(190000)).toBe(19);
  });

  test('pg_dump must be the server major version or newer', () => {
    expect(pgDumpStatus(18, 18)).toBe('ok');
    expect(pgDumpStatus(19, 18)).toBe('ok');
    expect(pgDumpStatus(17, 18)).toBe('too_old');
    expect(pgDumpStatus(null, 18)).toBe('missing');
  });
});

describe('readiness check (B-100 point 7, B-101 c)', () => {
  const now = at('2026-12-19T12:00:00Z');
  const healthy: BackupReadinessInput = {
    enabled: true,
    pg_dump: 'ok',
    last_status: 'succeeded',
    last_success_at: at('2026-12-19T02:00:00Z'),
    now,
  };

  test('ok with a usable pg_dump, a last run that did not fail and a backup within 26 h', () => {
    expect(backupReadiness(healthy)).toEqual({ status: 'ok', reason: null });
    expect(backupReadiness({ ...healthy, last_status: 'running' })).toEqual({
      status: 'ok',
      reason: null,
    });
    expect(
      backupReadiness({ ...healthy, last_success_at: new Date(now.getTime() - BACKUP_MAX_AGE_MS) }),
    ).toEqual({ status: 'ok', reason: null });
  });

  test('error when the newest backup is older than 26 h, or there is none', () => {
    expect(BACKUP_MAX_AGE_MS).toBe(26 * 3600_000);
    expect(
      backupReadiness({
        ...healthy,
        last_success_at: new Date(now.getTime() - BACKUP_MAX_AGE_MS - 1),
      }),
    ).toEqual({ status: 'error', reason: 'no_recent_backup' });
    expect(backupReadiness({ ...healthy, last_status: null, last_success_at: null })).toEqual({
      status: 'error',
      reason: 'no_recent_backup',
    });
  });

  test('error when the last run failed or was skipped, even with a recent backup', () => {
    expect(backupReadiness({ ...healthy, last_status: 'failed' })).toEqual({
      status: 'error',
      reason: 'last_run_failed',
    });
  });

  test('error when pg_dump is missing or too old', () => {
    expect(backupReadiness({ ...healthy, pg_dump: 'missing' }).reason).toBe('pg_dump_missing');
    expect(backupReadiness({ ...healthy, pg_dump: 'too_old' }).reason).toBe('pg_dump_too_old');
  });

  test('always ok while backups are off, even without pg_dump or backups', () => {
    expect(
      backupReadiness({
        enabled: false,
        pg_dump: 'missing',
        last_status: 'failed',
        last_success_at: null,
        now,
      }),
    ).toEqual({ status: 'ok', reason: null });
  });
});

describe('next run on the admin page (B-100 point 7)', () => {
  test('the next scheduled time is the first after now', () => {
    expect(nextScheduledRun(at('2026-12-19T09:00:00Z'), '02:00', 'UTC')).toEqual(
      at('2026-12-20T02:00:00Z'),
    );
    expect(nextScheduledRun(at('2026-12-19T01:00:00Z'), '02:00', 'UTC')).toEqual(
      at('2026-12-19T02:00:00Z'),
    );
    // Exactly at the time: that run is due now, the next one is tomorrow.
    expect(nextScheduledRun(at('2026-12-19T02:00:00Z'), '02:00', 'UTC')).toEqual(
      at('2026-12-20T02:00:00Z'),
    );
    expect(nextScheduledRun(at('2026-12-19T09:00:00Z'), '02:00', 'Europe/Rome')).toEqual(
      at('2026-12-20T01:00:00Z'),
    );
  });

  test('across DST, in the server time zone', () => {
    // Rome moves to summer time on 29 March 2026: 02:30 does not exist and runs at 03:30.
    expect(nextScheduledRun(at('2026-03-28T10:00:00Z'), '02:30', 'Europe/Rome')).toEqual(
      at('2026-03-29T01:30:00Z'),
    );
    expect(nextScheduledRun(at('2026-03-29T10:00:00Z'), '02:30', 'Europe/Rome')).toEqual(
      at('2026-03-30T00:30:00Z'),
    );
  });

  test('due now when never run or a scheduled run was missed; none while off', () => {
    const base = { enabled: true, time: '02:00', now: at('2026-12-19T09:00:00Z'), timeZone: 'UTC' };
    expect(backupNextRun({ ...base, last_started_at: at('2026-12-19T02:00:05Z') })).toEqual({
      at: at('2026-12-20T02:00:00Z'),
      due_now: false,
    });
    expect(backupNextRun({ ...base, last_started_at: null })?.due_now).toBe(true);
    expect(backupNextRun({ ...base, last_started_at: at('2026-12-18T02:00:00Z') })?.due_now).toBe(
      true,
    );
    expect(backupNextRun({ ...base, enabled: false, last_started_at: null })).toBeNull();
  });

  test('a skipped run is told apart from a failed one', () => {
    const skip = backupPreflight({ free_bytes: 0, estimate_bytes: 0, reserve_gb: 2 });
    expect(skip.ok).toBe(false);
    if (skip.ok) return;
    expect(backupOutcome('failed', skip.message)).toBe('skipped');
    expect(backupOutcome('failed', 'pg_dump failed: disk full')).toBe('failed');
    expect(backupOutcome('failed', null)).toBe('failed');
    expect(backupOutcome('succeeded', null)).toBe('succeeded');
    expect(backupOutcome('running', null)).toBe('running');
  });
});
