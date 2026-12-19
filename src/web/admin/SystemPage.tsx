// Admin › System (M14; DECISIONS B-100 points 1, 4, 5, 7): what runs and how it is doing, and
// the database backups: the four settings, Back up now, the backup directory and the kept
// backups. Times are shown in the server's time zone, the one the backup time is set in.
// Admins only; the server enforces it.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, type ReactNode, useEffect, useState } from 'react';
import { formatBytes } from '../../shared/domain/backup.ts';
import { can } from '../../shared/domain/permissions.ts';
import { type MessageKey, t } from '../../shared/i18n/index.ts';
import type {
  BackupRunStarted,
  BackupSettings,
  BackupStatus,
} from '../../shared/schemas/backup.ts';
import type { SystemStatus } from '../../shared/schemas/system.ts';
import { Button } from '../components/ui/button.tsx';
import { Input, Label } from '../components/ui/input.tsx';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../components/ui/table.tsx';
import { ApiError, api } from '../lib/api.ts';
import { formatInstant } from '../lib/format.ts';
import { useSession } from '../session.tsx';
import { saveErrorMessage } from './errors.ts';

const SYSTEM_KEY = ['system-status'] as const;
const BACKUPS_KEY = ['backups'] as const;

function When({ iso, timeZone }: { iso: string | null; timeZone: string }) {
  if (!iso) return <>{t('system.never')}</>;
  return <time dateTime={iso}>{formatInstant(iso, timeZone)}</time>;
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-1 sm:grid-cols-[14rem_1fr]">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="break-words">{children}</dd>
    </div>
  );
}

const JOB_STATUS: Record<'running' | 'succeeded' | 'failed', MessageKey> = {
  running: 'system.job_running',
  succeeded: 'system.job_succeeded',
  failed: 'system.job_failed',
};

function SystemSection() {
  const status = useQuery({
    queryKey: SYSTEM_KEY,
    queryFn: () => api<SystemStatus>('/system/status'),
  });
  if (status.isPending) return <p className="mt-4">{t('common.loading')}</p>;
  if (status.isError) return <p className="mt-4">{t('common.load_error')}</p>;
  const s = status.data;
  const tz = s.time_zone;
  const disk =
    s.data_dir.disk_free_bytes === null || s.data_dir.disk_total_bytes === null
      ? t('system.unknown')
      : t('system.disk_free', {
          free: formatBytes(s.data_dir.disk_free_bytes),
          total: formatBytes(s.data_dir.disk_total_bytes),
        });
  return (
    <>
      <dl className="mt-4 grid gap-3">
        <Fact label={t('system.version')}>{s.version}</Fact>
        <Fact label={t('system.database')}>
          {t('system.database_value', {
            postgres: s.postgres_version,
            migration: s.migrations.latest ?? '—',
          })}
          {s.migrations.pending > 0 && (
            <span className="block text-destructive">
              {t('system.migrations_pending', { count: s.migrations.pending })}
            </span>
          )}
        </Fact>
        <Fact label={t('system.data_dir')}>
          <span className="block font-mono text-sm">{s.data_dir.path}</span>
          <span className="block">{disk}</span>
          <span className="block">
            {t('system.files', {
              count: s.data_dir.files_count,
              size: formatBytes(s.data_dir.files_bytes),
            })}
          </span>
        </Fact>
        <Fact label={t('system.mqtt')}>{t(`system.mqtt_${s.mqtt}`)}</Fact>
        <Fact label={t('system.scheduler')}>
          {s.scheduler_last_tick_at ? (
            <>
              {t('system.scheduler_tick')} <When iso={s.scheduler_last_tick_at} timeZone={tz} />
            </>
          ) : (
            <span className="text-destructive">{t('system.scheduler_stopped')}</span>
          )}
        </Fact>
        <Fact label={t('system.time_zone')}>{tz}</Fact>
      </dl>
      <h3 className="mt-6 font-medium">{t('system.jobs')}</h3>
      <Table className="mt-2">
        <TableHeader>
          <TableRow>
            <TableHead>{t('system.job')}</TableHead>
            <TableHead>{t('system.job_last_start')}</TableHead>
            <TableHead>{t('common.status')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {s.jobs.map((job) => (
            <TableRow key={job.name}>
              <TableCell className="font-mono text-sm">{job.name}</TableCell>
              <TableCell>
                <When iso={job.last_started_at} timeZone={tz} />
              </TableCell>
              <TableCell>
                {job.last_status ? t(JOB_STATUS[job.last_status]) : '—'}
                {job.last_error && (
                  <span className="block text-sm text-destructive">{job.last_error}</span>
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </>
  );
}

const OUTCOME: Record<'running' | 'succeeded' | 'failed' | 'skipped', MessageKey> = {
  running: 'system.backup_outcome_running',
  succeeded: 'system.backup_outcome_succeeded',
  failed: 'system.backup_outcome_failed',
  skipped: 'system.backup_outcome_skipped',
};

function BackupSettingsForm({ saved, timeZone }: { saved: BackupSettings; timeZone: string }) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState(saved);
  const [message, setMessage] = useState<string | null>(null);
  // A save, or a change elsewhere, shows the stored values again.
  useEffect(() => setForm(saved), [saved]);
  const save = useMutation({
    mutationFn: (value: BackupSettings) =>
      api<BackupSettings>('/backups/settings', { method: 'PUT', body: value }),
    onSuccess: async () => {
      setMessage(t('system.backup_saved'));
      await queryClient.invalidateQueries({ queryKey: BACKUPS_KEY });
    },
    onError: (err) => setMessage(saveErrorMessage(err, t('common.error.generic'))),
  });
  function submit(event: FormEvent) {
    event.preventDefault();
    setMessage(null);
    save.mutate(form);
  }
  return (
    <form
      onSubmit={submit}
      className="mt-4 grid max-w-md gap-4"
      aria-label={t('system.backup_settings')}
    >
      <label className="flex min-h-11 items-center gap-3">
        <input
          type="checkbox"
          className="size-5"
          checked={form.enabled}
          onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
        />
        {t('system.backup_enabled')}
      </label>
      <p className="-mt-3 text-sm text-muted-foreground">{t('system.backup_enabled_hint')}</p>
      <div className="grid gap-1">
        <Label htmlFor="backup-time">{t('system.backup_time')}</Label>
        <Input
          id="backup-time"
          type="time"
          required
          value={form.time}
          onChange={(e) => setForm({ ...form, time: e.target.value })}
        />
        <p className="text-sm text-muted-foreground">
          {t('system.backup_time_hint', { zone: timeZone })}
        </p>
      </div>
      <div className="grid gap-1">
        <Label htmlFor="backup-keep">{t('system.backup_keep')}</Label>
        <Input
          id="backup-keep"
          type="number"
          min={1}
          max={30}
          step={1}
          required
          value={form.keep}
          onChange={(e) => setForm({ ...form, keep: e.target.valueAsNumber })}
        />
        <p className="text-sm text-muted-foreground">{t('system.backup_keep_hint')}</p>
      </div>
      <div className="grid gap-1">
        <Label htmlFor="backup-reserve">{t('system.backup_reserve')}</Label>
        <Input
          id="backup-reserve"
          type="number"
          min={1}
          max={1000}
          step={1}
          required
          value={form.reserve_gb}
          onChange={(e) => setForm({ ...form, reserve_gb: e.target.valueAsNumber })}
        />
        <p className="text-sm text-muted-foreground">{t('system.backup_reserve_hint')}</p>
      </div>
      <div className="flex items-center gap-3">
        <Button type="submit" disabled={save.isPending}>
          {save.isPending ? t('common.saving') : t('common.save')}
        </Button>
        {message && (
          <p role="status" className="text-sm">
            {message}
          </p>
        )}
      </div>
    </form>
  );
}

function BackupsSection() {
  const queryClient = useQueryClient();
  const status = useQuery({
    queryKey: BACKUPS_KEY,
    queryFn: () => api<BackupStatus>('/backups'),
    // While a backup runs, check every few seconds until it ends.
    refetchInterval: (query) => (query.state.data?.running ? 3000 : false),
  });
  const [runMessage, setRunMessage] = useState<string | null>(null);
  const run = useMutation({
    mutationFn: () => api<BackupRunStarted>('/backups/run', { method: 'POST' }),
    onSuccess: async () => {
      setRunMessage(t('system.backup_started'));
      await queryClient.invalidateQueries({ queryKey: BACKUPS_KEY });
      await queryClient.invalidateQueries({ queryKey: SYSTEM_KEY });
    },
    onError: async (err) => {
      if (err instanceof ApiError && err.code === 'BACKUP_RUNNING') {
        setRunMessage(t('system.backup_already_running'));
        await queryClient.invalidateQueries({ queryKey: BACKUPS_KEY });
      } else {
        setRunMessage(saveErrorMessage(err, t('common.error.generic')));
      }
    },
  });

  if (status.isPending) return <p className="mt-4">{t('common.loading')}</p>;
  if (status.isError) return <p className="mt-4">{t('common.load_error')}</p>;
  const b = status.data;
  const tz = b.time_zone;
  const latest = b.backups[0];
  return (
    <>
      <dl className="mt-4 grid gap-3">
        <Fact label={t('system.backup_latest')}>
          {latest ? (
            <>
              <When iso={latest.at} timeZone={tz} /> · {formatBytes(latest.size_bytes)}
            </>
          ) : (
            <span className="text-destructive">{t('system.backup_none')}</span>
          )}
        </Fact>
        <Fact label={t('system.backup_last_run')}>
          {b.last_run ? (
            <>
              <span
                className={
                  b.last_run.outcome === 'failed' || b.last_run.outcome === 'skipped'
                    ? 'text-destructive'
                    : ''
                }
              >
                {t(OUTCOME[b.last_run.outcome])}
              </span>{' '}
              <When iso={b.last_run.started_at} timeZone={tz} />
              {b.last_run.error && <span className="block text-sm">{b.last_run.error}</span>}
            </>
          ) : (
            t('system.never')
          )}
        </Fact>
        <Fact label={t('system.backup_next_run')}>
          {b.next_run === null ? (
            t('system.backup_off')
          ) : b.next_run.due_now ? (
            t('system.backup_due_now')
          ) : (
            <When iso={b.next_run.at} timeZone={tz} />
          )}
        </Fact>
        <Fact label={t('system.pg_dump')}>
          {b.pg_dump.status === 'ok' ? (
            t('system.pg_dump_ok', { version: b.pg_dump.version ?? '' })
          ) : (
            <span className="text-destructive">
              {b.pg_dump.status === 'missing'
                ? t('system.pg_dump_missing', { server: b.pg_dump.server_version })
                : t('system.pg_dump_too_old', {
                    version: b.pg_dump.version ?? '',
                    server: b.pg_dump.server_version,
                  })}
            </span>
          )}
        </Fact>
      </dl>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Button
          type="button"
          disabled={b.running || run.isPending}
          onClick={() => {
            setRunMessage(null);
            run.mutate();
          }}
        >
          {b.running ? t('system.backup_running') : t('system.backup_now')}
        </Button>
        {runMessage && (
          <p role="status" className="text-sm">
            {runMessage}
          </p>
        )}
      </div>

      <h3 className="mt-6 font-medium">{t('system.backup_settings')}</h3>
      <BackupSettingsForm saved={b.settings} timeZone={tz} />

      <h3 className="mt-6 font-medium">{t('system.backup_dir')}</h3>
      <p className="mt-2 font-mono text-sm break-all">{b.backup_dir}</p>
      <p className="mt-1">
        {t('system.backup_dir_space', {
          free: b.free_bytes === null ? t('system.unknown') : formatBytes(b.free_bytes),
          size: formatBytes(b.total_bytes),
        })}
      </p>
      <p className="mt-1 text-sm text-muted-foreground">{t('system.backup_dir_hint')}</p>

      <h3 className="mt-6 font-medium">{t('system.backup_kept', { count: b.backups.length })}</h3>
      {b.backups.length === 0 ? (
        <p className="mt-2">{t('system.backup_none')}</p>
      ) : (
        <Table className="mt-2">
          <TableHeader>
            <TableRow>
              <TableHead>{t('system.backup_name')}</TableHead>
              <TableHead>{t('system.backup_taken')}</TableHead>
              <TableHead className="text-right">{t('system.backup_size')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {b.backups.map((file) => (
              <TableRow key={file.name}>
                <TableCell className="font-mono text-sm">{file.name}</TableCell>
                <TableCell>
                  <When iso={file.at} timeZone={tz} />
                </TableCell>
                <TableCell className="text-right">{formatBytes(file.size_bytes)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      <p className="mt-2 text-sm text-muted-foreground">{t('system.backup_restore_hint')}</p>
    </>
  );
}

export function SystemPage() {
  const { user } = useSession();
  if (!can(user, 'settings.manage')) {
    return (
      <section className="mx-auto max-w-4xl p-6">
        <p>{t('admin.not_allowed')}</p>
      </section>
    );
  }
  return (
    <section className="mx-auto max-w-4xl p-6">
      <h1 className="text-2xl font-semibold">{t('system.title')}</h1>
      <h2 className="mt-6 text-xl font-semibold">{t('system.status')}</h2>
      <SystemSection />
      {can(user, 'backups.manage') && (
        <>
          <h2 className="mt-10 text-xl font-semibold">{t('system.backups')}</h2>
          <BackupsSection />
        </>
      )}
    </section>
  );
}
