// The *System* section of the System page (M14): what an administrator checks first when
// something is wrong. Read only; the same facts as /health/ready, with details, for Admins.

import { readFile, statfs } from 'node:fs/promises';
import path from 'node:path';
import { sql } from 'kysely';
import type { SystemStatus } from '../../../shared/schemas/system.ts';
import type { Db } from '../../db/connection.ts';
import { appliedMigrations, pendingMigrations } from '../../db/migrate.ts';

const PACKAGE_JSON = path.resolve(import.meta.dirname, '../../../../package.json');

let version: Promise<string> | null = null;

/** ManQI's version from package.json, read once. */
function readVersion(): Promise<string> {
  version ??= readFile(PACKAGE_JSON, 'utf8').then(
    (text) => (JSON.parse(text) as { version: string }).version,
  );
  return version;
}

export type SystemDeps = {
  db: Db;
  dataDir: string;
  timeZone: string;
  scheduler: { lastTickAt: () => Date | null };
  /** Unset with MANQI_MQTT_MODE=off. */
  mqtt?: { ok: () => boolean };
};

async function disk(dir: string): Promise<{ free: number | null; total: number | null }> {
  try {
    const stats = await statfs(dir);
    return { free: stats.bavail * stats.bsize, total: stats.blocks * stats.bsize };
  } catch {
    return { free: null, total: null };
  }
}

export async function systemStatus(deps: SystemDeps): Promise<SystemStatus> {
  const { db } = deps;
  const [applied, pending, server, files, jobs, space] = await Promise.all([
    appliedMigrations(db),
    pendingMigrations(db),
    sql<{ v: string }>`select current_setting('server_version') as v`.execute(db),
    db
      .selectFrom('files')
      .select((eb) => [
        eb.fn.countAll<number>().as('count'),
        eb.fn.coalesce(eb.fn.sum<number>('size_bytes'), sql<number>`0`).as('bytes'),
      ])
      .executeTakeFirstOrThrow(),
    db.selectFrom('job_state').selectAll().orderBy('job_name').execute(),
    disk(deps.dataDir),
  ]);
  const tick = deps.scheduler.lastTickAt();
  return {
    version: await readVersion(),
    migrations: { latest: applied.at(-1) ?? null, pending: pending.length },
    postgres_version: server.rows[0]?.v ?? '',
    time_zone: deps.timeZone,
    data_dir: {
      path: deps.dataDir,
      disk_free_bytes: space.free,
      disk_total_bytes: space.total,
      files_count: Number(files.count),
      files_bytes: Number(files.bytes),
    },
    mqtt: deps.mqtt ? (deps.mqtt.ok() ? 'ok' : 'error') : 'off',
    scheduler_last_tick_at: tick ? tick.toISOString() : null,
    jobs: jobs.map((j) => ({
      name: j.job_name,
      last_started_at: j.last_started_at?.toISOString() ?? null,
      last_finished_at: j.last_finished_at?.toISOString() ?? null,
      last_status: j.last_status,
      last_error: j.last_error,
    })),
  };
}
