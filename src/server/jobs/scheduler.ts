// In-process scheduler (ARCHITECTURE §12, DECISIONS A-14). ManQI runs as one process, so a
// timer is enough: every tick (30 s) runs each job whose interval has elapsed since its last
// start (or, for a job with `dueIfStartedBefore`, whose time of day has come), one after
// another. `job_state` records every run.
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
  /**
   * Instead of `intervalMs`, for jobs that run at a time of day (`backup.daily`): the job is due
   * when its last start was at or before the returned instant; null means not due (e.g. turned
   * off). Never started counts as due.
   */
  dueIfStartedBefore?: (ctx: { db: Db; now: Date }) => Promise<Date | null>;
  /**
   * A run still marked `running` that started less than this ago is not started again, because
   * another process (e.g. `manqi backup`) may be running it. Older ones count as crashed.
   */
  runningTimeoutMs?: number;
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

export function errorMessage(err: unknown): string {
  const message = err instanceof Error ? err.message || err.name : String(err);
  return message.slice(0, MAX_ERROR_LENGTH);
}

/**
 * Marks the job as running at `at` if its last start was at or before `dueIfStartedBefore`
 * (and, with `runningTimeoutMs`, no recent run is still marked running); false when it is not
 * due or claimed elsewhere. One atomic statement. Also used by manual runs (`manqi backup`).
 */
export async function claimJob(
  db: Db,
  job: Pick<Job, 'name' | 'runningTimeoutMs'>,
  at: Date,
  dueIfStartedBefore: Date,
): Promise<boolean> {
  const timeout = job.runningTimeoutMs;
  const claimed = await db
    .insertInto('job_state')
    .values({ job_name: job.name, last_started_at: at, last_status: 'running', last_error: null })
    .onConflict((oc) =>
      oc
        .column('job_name')
        .doUpdateSet({ last_started_at: at, last_status: 'running', last_error: null })
        .where((eb) => {
          const due = eb.or([
            eb('job_state.last_started_at', 'is', null),
            eb('job_state.last_started_at', '<=', dueIfStartedBefore),
          ]);
          if (timeout === undefined) return due;
          return eb.and([
            due,
            eb.or([
              eb('job_state.last_status', 'is', null),
              eb('job_state.last_status', '<>', 'running'),
              eb('job_state.last_started_at', '<=', new Date(at.getTime() - timeout)),
            ]),
          ]);
        }),
    )
    .returning('job_name')
    .executeTakeFirst();
  return claimed !== undefined;
}

/** Records the end of a claimed run: `succeeded` without `err`, else `failed` with its message. */
export async function finishJob(
  db: Db,
  name: string,
  finishedAt: Date,
  err: unknown | null,
): Promise<void> {
  await db
    .updateTable('job_state')
    .set(
      err === null
        ? { last_finished_at: finishedAt, last_status: 'succeeded', last_error: null }
        : { last_finished_at: finishedAt, last_status: 'failed', last_error: errorMessage(err) },
    )
    .where('job_name', '=', name)
    .execute();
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

  async function runJob(job: Job, log: SchedulerLogger): Promise<void> {
    const startedAt = now();
    const due = job.dueIfStartedBefore
      ? await job.dueIfStartedBefore({ db, now: startedAt })
      : new Date(startedAt.getTime() - job.intervalMs);
    if (due === null || !(await claimJob(db, job, startedAt, due))) return;

    const jobLog = withFields(log, { job: job.name });
    try {
      await job.run({ db, now: startedAt, log: jobLog });
      await finishJob(db, job.name, now(), null);
    } catch (err) {
      jobLog.error({ err }, 'Job failed');
      await finishJob(db, job.name, now(), err);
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
