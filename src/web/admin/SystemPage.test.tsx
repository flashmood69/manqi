// @vitest-environment jsdom
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { BackupStatus } from '../../shared/schemas/backup.ts';
import type { SystemStatus } from '../../shared/schemas/system.ts';
import { apiError, type FakeRequest, fakeServer, json, renderApp } from '../testing.tsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const GB = 1024 ** 3;

function system(overrides: Partial<SystemStatus> = {}): SystemStatus {
  return {
    version: '0.1.0',
    migrations: { latest: '0023_backup_notifications', pending: 0 },
    postgres_version: '18.1',
    time_zone: 'UTC',
    data_dir: {
      path: '/var/lib/manqi',
      disk_free_bytes: 30 * GB,
      disk_total_bytes: 40 * GB,
      files_count: 1,
      files_bytes: 2 * 1024 ** 2,
    },
    mqtt: 'ok',
    scheduler_last_tick_at: '2026-12-19T09:00:00.000Z',
    jobs: [
      {
        name: 'pm.generate',
        last_started_at: '2026-12-19T09:00:00.000Z',
        last_finished_at: '2026-12-19T09:00:01.000Z',
        last_status: 'failed',
        last_error: 'schedule 42 failed',
      },
    ],
    ...overrides,
  };
}

function backups(overrides: Partial<BackupStatus> = {}): BackupStatus {
  return {
    settings: { enabled: true, time: '02:00', keep: 7, reserve_gb: 2 },
    time_zone: 'UTC',
    backup_dir: '/var/lib/manqi/backups',
    free_bytes: 30 * GB,
    total_bytes: 3 * 1024 ** 2,
    backups: [
      {
        name: 'manqi-20261219T020000000Z.dump',
        at: '2026-12-19T02:00:00.000Z',
        size_bytes: 3 * 1024 ** 2,
      },
    ],
    last_run: {
      outcome: 'skipped',
      started_at: '2026-12-19T08:00:00.000Z',
      finished_at: '2026-12-19T08:00:01.000Z',
      error: 'not enough free space: needs 3.0 GB, has 1.0 GB',
    },
    next_run: { at: '2026-12-20T02:00:00.000Z', due_now: false },
    pg_dump: { status: 'ok', version: 18, server_version: 18 },
    running: false,
    ...overrides,
  };
}

function systemServer(
  initial: BackupStatus = backups(),
  onWrite?: (req: FakeRequest) => Response | undefined,
) {
  let state = initial;
  return fakeServer('admin', (req) => {
    if (req.url === '/api/v1/system/status') return json(system());
    if (req.method === 'GET' && req.url === '/api/v1/backups') return json(state);
    const custom = onWrite?.(req);
    if (custom) return custom;
    if (req.method === 'PUT' && req.url === '/api/v1/backups/settings') {
      const settings = req.body as BackupStatus['settings'];
      // As the server does: no next run while backups are off.
      state = { ...state, settings, next_run: settings.enabled ? state.next_run : null };
      return json(req.body);
    }
    if (req.method === 'POST' && req.url === '/api/v1/backups/run') {
      state = { ...state, running: true };
      return json({ id: '019a8c7e-0000-7000-8000-0000000000b1' }, 202);
    }
    return undefined;
  });
}

describe('Admin › System', () => {
  test('shows the status, the last backup run with its reason and the kept backups', async () => {
    systemServer();
    renderApp('/admin/system');
    expect(
      await screen.findByText('PostgreSQL 18.1, migration 0023_backup_notifications'),
    ).toBeTruthy();
    expect(screen.getByText('30.0 GB free of 40.0 GB on this disk')).toBeTruthy();
    expect(screen.getByText('1 uploaded file, 2.0 MB')).toBeTruthy();
    expect(screen.getByText('Running')).toBeTruthy();
    const job = screen.getByText('pm.generate').closest('tr') as HTMLElement;
    expect(within(job).getByText('Failed')).toBeTruthy();
    expect(within(job).getByText('schedule 42 failed')).toBeTruthy();

    expect(await screen.findByText('Skipped')).toBeTruthy();
    expect(screen.getByText('not enough free space: needs 3.0 GB, has 1.0 GB')).toBeTruthy();
    expect(screen.getByText('Version 18, ready')).toBeTruthy();
    expect(screen.getByText('/var/lib/manqi/backups')).toBeTruthy();
    expect(screen.getByText('Kept backups (1)')).toBeTruthy();
    const row = screen.getByText('manqi-20261219T020000000Z.dump').closest('tr') as HTMLElement;
    expect(within(row).getByText('3.0 MB')).toBeTruthy();
    expect(screen.getByText(/in the server time zone \(UTC\)/)).toBeTruthy();
  });

  test('saves the four backup settings', async () => {
    const requests = systemServer();
    renderApp('/admin/system');
    const form = await screen.findByRole('form', { name: 'Backup settings' });
    fireEvent.click(within(form).getByLabelText('Automatic daily backup'));
    fireEvent.change(within(form).getByLabelText('Time'), { target: { value: '03:30' } });
    fireEvent.change(within(form).getByLabelText('Backups to keep'), { target: { value: '5' } });
    fireEvent.change(within(form).getByLabelText('Always keep free (GB)'), {
      target: { value: '4' },
    });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Backup settings saved.')).toBeTruthy();
    expect(requests.find((r) => r.method === 'PUT')?.body).toEqual({
      enabled: false,
      time: '03:30',
      keep: 5,
      reserve_gb: 4,
    });
    expect(await screen.findByText('Automatic backups are off')).toBeTruthy();
  });

  test('a refused setting shows why', async () => {
    systemServer(backups(), (req) =>
      req.method === 'PUT' ? apiError(400, 'VALIDATION_FAILED') : undefined,
    );
    renderApp('/admin/system');
    const form = await screen.findByRole('form', { name: 'Backup settings' });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    expect(
      await screen.findByText('Some fields are not valid. Check them and try again.'),
    ).toBeTruthy();
  });

  test('Back up now starts a backup and is disabled while it runs', async () => {
    const requests = systemServer();
    renderApp('/admin/system');
    fireEvent.click(await screen.findByRole('button', { name: 'Back up now' }));
    expect(
      await screen.findByText('The backup has started. This page shows the result when it ends.'),
    ).toBeTruthy();
    const running = await screen.findByRole('button', { name: 'Backup running…' });
    expect((running as HTMLButtonElement).disabled).toBe(true);
    expect(requests.filter((r) => r.method === 'POST')).toHaveLength(1);
  });

  test('a backup already running is explained', async () => {
    systemServer(backups(), (req) =>
      req.method === 'POST' ? apiError(409, 'BACKUP_RUNNING') : undefined,
    );
    renderApp('/admin/system');
    fireEvent.click(await screen.findByRole('button', { name: 'Back up now' }));
    expect(
      await screen.findByText('A backup is already running. Wait until it has ended.'),
    ).toBeTruthy();
  });

  test('no backup yet, pg_dump missing, due now', async () => {
    systemServer(
      backups({
        backups: [],
        total_bytes: 0,
        last_run: null,
        next_run: { at: '2026-12-20T02:00:00.000Z', due_now: true },
        pg_dump: { status: 'missing', version: null, server_version: 18 },
      }),
    );
    renderApp('/admin/system');
    expect((await screen.findAllByText('No backup yet')).length).toBe(2);
    expect(screen.getByText('Due now: it starts within a minute')).toBeTruthy();
    expect(
      screen.getByText('Not found: install the PostgreSQL 18 client tools or set MANQI_PG_DUMP.'),
    ).toBeTruthy();
  });

  test('the admin hub links to it; other roles cannot open it', async () => {
    systemServer();
    renderApp('/admin');
    expect(await screen.findByRole('link', { name: /System/ })).toBeTruthy();
    cleanup();
    fakeServer('manager', () => undefined);
    renderApp('/admin/system');
    expect(await screen.findByText('You do not have access to this page.')).toBeTruthy();
  });
});
