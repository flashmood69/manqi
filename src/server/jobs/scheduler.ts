// In-process scheduler (ARCHITECTURE §12, DECISIONS A-14). ManQI runs as one process, so a
// timer is enough: every tick (30 s) runs each job whose interval has elapsed since its last
// start, one after another. `job_state` records every run.
//
// A job is claimed with one atomic statement before it runs, so it never runs twice, even if
// ticks overlap or a second process is started by mistake. A job left "running" by a crash
// simply runs again when it is next due; jobs must therefore be idempotent.

import type { Db } from '../db/connection.ts';

/** The subset of the Pino/Fastify logger the scheduler uses. */
export type SchedulerLogger = {
  debug: (obj: object, msg: string) => void;
  info: (obj: object, msg: string) => void;
  warn: (obj: object, msg: string) => void;
  error: (obj: object, msg: string) => void;
};

export type JobContext = {
  db: Db;
  /** The scheduler's clock at the start of this run; use it instead of new Date(). */
  now: Date;
  log: SchedulerLogger;
};

export type Job = {
  name: string;
  intervalMs: number;
  run: (ctx: JobContext) => Promise<void>;
};

export type SchedulerOptions = {
  db: Db;
  jobs: Job[];
  now: () => Date;
  tickMs?: number;
};

export type Scheduler = {
  /** Ticks now and then every `tickMs`. */
  start: (log: SchedulerLogger) => void;
  /** Stops the timer and waits for a running tick to finish. */
  stop: () => Promise<void>;
  /** One pass over all jobs. A call while a tick is running joins that tick. */
  tick: (log: SchedulerLogger) => Promise<void>;
  /** When the last tick started; null before the first one. */
  lastTickAt: () => Date | null;
};

const DEFAULT_TICK_MS = 30_000;
const MAX_ERROR_LENGTH = 2000;

function withFields(log: SchedulerLogger, fields: object): SchedulerLogger {
  return {
    debug: (obj, msg) => log.debug({ ...fields, ...obj }, msg),
    info: (obj, msg) => log.info({ ...fields, ...obj }, msg),
    warn: (obj, msg) => log.warn({ ...fields, ...obj }, msg),
    error: (obj, msg) => log.error({ ...fields, ...obj }, msg),
  };
}

function errorMessage(err: unknown): string {
  const message = err instanceof Error ? err.message || err.name : String(err);
  return message.slice(0, MAX_ERROR_LENGTH);
}

export function createScheduler(options: SchedulerOptions): Scheduler {
  const { db, jobs, now } = options;
  const tickMs = options.tickMs ?? DEFAULT_TICK_MS;

  const names = new Set<string>();
  for (const job of jobs) {
    if (names.has(job.name)) throw new Error(`Duplicate job name: ${job.name}`);
    names.add(job.name);
    if (!(job.intervalMs > 0)) {
      throw new Error(`Job ${job.name}: intervalMs must be a positive number`);
    }
  }

  let lastTickAt: Date | null = null;
  let running: Promise<void> | null = null;
  let timer: NodeJS.Timeout | null = null;
  let stopped = true;

  /** Marks the job as running if it is due; false when it is not due (or claimed elsewhere). */
  async function claim(job: Job, at: Date): Promise<boolean> {
    const dueIfStartedBefore = new Date(at.getTime() - job.intervalMs);
    const claimed = await db
      .insertInto('job_state')
      .values({ job_name: job.name, last_started_at: at, last_status: 'running', last_error: null })
      .onConflict((oc) =>
        oc
          .column('job_name')
          .doUpdateSet({ last_started_at: at, last_status: 'running', last_error: null })
          .where((eb) =>
            eb.or([
              eb('job_state.last_started_at', 'is', null),
              eb('job_state.last_started_at', '<=', dueIfStartedBefore),
            ]),
          ),
      )
      .returning('job_name')
      .executeTakeFirst();
    return claimed !== undefined;
  }

  async function runJob(job: Job, log: SchedulerLogger): Promise<void> {
    const startedAt = now();
    if (!(await claim(job, startedAt))) return;

    const jobLog = withFields(log, { job: job.name });
    try {
      await job.run({ db, now: startedAt, log: jobLog });
      await db
        .updateTable('job_state')
        .set({ last_finished_at: now(), last_status: 'succeeded', last_error: null })
        .where('job_name', '=', job.name)
        .execute();
    } catch (err) {
      jobLog.error({ err }, 'Job failed');
      await db
        .updateTable('job_state')
        .set({ last_finished_at: now(), last_status: 'failed', last_error: errorMessage(err) })
        .where('job_name', '=', job.name)
        .execute();
    }
  }

  async function runTick(log: SchedulerLogger): Promise<void> {
    try {
      lastTickAt = now();
      for (const job of jobs) await runJob(job, log);
    } catch (err) {
      // E.g. the database is unreachable: try again on the next tick.
      log.error({ err }, 'Scheduler tick failed');
    }
  }

  function tick(log: SchedulerLogger): Promise<void> {
    if (!running) {
      running = runTick(log).finally(() => {
        running = null;
      });
    }
    return running;
  }

  function scheduleNext(log: SchedulerLogger): void {
    if (stopped) return;
    timer = setTimeout(() => {
      void tick(log).then(() => scheduleNext(log));
    }, tickMs);
  }

  return {
    start: (log) => {
      if (!stopped) return;
      stopped = false;
      void tick(log).then(() => scheduleNext(log));
    },
    stop: async () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
      await running;
    },
    tick,
    lastTickAt: () => lastTickAt,
  };
}
