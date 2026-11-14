// Liveness and readiness (ARCHITECTURE §14, PRD PLT-06). Public and unauthenticated, so
// failures are reported as "error" only; details go to the log.
// MQTT, scheduler and backup checks are added by the tasks that build those parts.

import { statfs } from 'node:fs/promises';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import type { Db } from '../db/connection.ts';

const DATABASE_TIMEOUT_MS = 2000;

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

export function registerHealthRoutes(
  app: FastifyInstance,
  deps: { db: Db; dataDir: string },
): void {
  // Probed every few seconds by Docker or a load balancer: log only problems.
  const logLevel = atLeastWarn(app.log.level);

  app.get('/health', { logLevel }, async () => ({ status: 'ok' }));

  app.get('/health/ready', { logLevel }, async (request, reply) => {
    const [database, data_dir] = await Promise.all([
      checkDatabase(deps.db, request.log),
      checkDataDir(deps.dataDir, request.log),
    ]);
    const ready = database.status === 'ok' && data_dir.status === 'ok';
    return reply
      .status(ready ? 200 : 503)
      .send({ status: ready ? 'ready' : 'not_ready', checks: { database, data_dir } });
  });
}
