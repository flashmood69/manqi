// Liveness and readiness (ARCHITECTURE §14, PRD PLT-06). Public and unauthenticated, so
// failures are reported as "error" only; details go to the log.

import { statfs } from 'node:fs/promises';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import type { Db } from '../db/connection.ts';
import type { BackupHealth } from '../modules/backup/service.ts';

const DATABASE_TIMEOUT_MS = 2000;
/** The backup check reads settings, job state and the backup directory, and may run pg_dump. */
const BACKUP_TIMEOUT_MS = 5000;

type Check = { status: 'ok' | 'error' } & Record<string, unknown>;

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function checkDatabase(db: Db, log: FastifyBaseLogger): Promise<Check> {
  try {
    await withTimeout(sql`select 1`.execute(db), DATABASE_TIMEOUT_MS);
    return { status: 'ok' };
  } catch (err) {
    log.warn({ err, check: 'database' }, 'Readiness check failed');
    return { status: 'error' };
  }
}

/** Free space is reported only; low space never makes ManQI "not ready" (ARCHITECTURE §14). */
async function checkDataDir(dataDir: string, log: FastifyBaseLogger): Promise<Check> {
  try {
    const stats = await statfs(dataDir);
    return { status: 'ok', free_bytes: stats.bavail * stats.bsize };
  } catch (err) {
    log.warn({ err, check: 'data_dir' }, 'Readiness check failed');
    return { status: 'error' };
  }
}

const LEVEL_ORDER = ['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent'] as const;
type Level = (typeof LEVEL_ORDER)[number];

/** A route log level replaces the instance level, so never go below the configured one. */
function atLeastWarn(level: string): Level {
  const index = LEVEL_ORDER.indexOf(level as Level);
  return index > LEVEL_ORDER.indexOf('warn') ? (LEVEL_ORDER[index] ?? 'warn') : 'warn';
}

/**
 * Reported only: a long job (e.g. the nightly backup) delays ticks without making ManQI
 * "not ready". Fails only when the scheduler has never ticked, i.e. it is not running.
 */
function checkScheduler(scheduler: SchedulerStatus): Check {
  const last = scheduler.lastTickAt();
  return { status: last ? 'ok' : 'error', last_tick_at: last ? last.toISOString() : null };
}

export type SchedulerStatus = { lastTickAt: () => Date | null };

/**
 * MQTT (DECISIONS B-91): ok when the embedded broker listens or the external client is
 * connected; always ok when MQTT is off (no `mqtt` given).
 */
export type MqttStatus = { ok: () => boolean };

/**
 * Backups (B-100 point 7, B-101 c): `error` after a failed or skipped run, without a backup
 * younger than 26 h, or without a usable `pg_dump`; always ok while backups are off. Reported
 * only, like free space: a backup problem never takes a working instance out of service.
 */
async function checkBackup(
  backup: (now: Date) => Promise<BackupHealth>,
  now: Date,
  log: FastifyBaseLogger,
): Promise<Check> {
  try {
    const health = await withTimeout(backup(now), BACKUP_TIMEOUT_MS);
    if (health.status === 'error') {
      log.warn({ check: 'backup', reason: health.reason }, 'Readiness check reports a problem');
    }
    return { status: health.status, enabled: health.enabled };
  } catch (err) {
    log.warn({ err, check: 'backup' }, 'Readiness check failed');
    return { status: 'error' };
  }
}

export function registerHealthRoutes(
  app: FastifyInstance,
  deps: {
    db: Db;
    dataDir: string;
    scheduler: SchedulerStatus;
    mqtt?: MqttStatus;
    backup?: (now: Date) => Promise<BackupHealth>;
    now: () => Date;
  },
): void {
  // Probed every few seconds by Docker or a load balancer: log only problems.
  const logLevel = atLeastWarn(app.log.level);

  app.get('/health', { logLevel }, async () => ({ status: 'ok' }));

  app.get('/health/ready', { logLevel }, async (request, reply) => {
    const [database, data_dir] = await Promise.all([
      checkDatabase(deps.db, request.log),
      checkDataDir(deps.dataDir, request.log),
    ]);
    const scheduler = checkScheduler(deps.scheduler);
    const mqtt: Check = { status: (deps.mqtt?.ok() ?? true) ? 'ok' : 'error' };
    if (mqtt.status === 'error') request.log.warn({ check: 'mqtt' }, 'Readiness check failed');
    const ready = [database, data_dir, scheduler, mqtt].every((check) => check.status === 'ok');
    // Reported only: not part of `ready`.
    const backup = deps.backup ? await checkBackup(deps.backup, deps.now(), request.log) : null;
    const checks = { database, data_dir, scheduler, mqtt, ...(backup ? { backup } : {}) };
    return reply.status(ready ? 200 : 503).send({ status: ready ? 'ready' : 'not_ready', checks });
  });
}
