import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { migrateToLatest } from '../../src/server/db/migrate.ts';
import { heartbeatJob } from '../../src/server/jobs/heartbeat.ts';
import {
  createScheduler,
  type Job,
  type SchedulerLogger,
} from '../../src/server/jobs/scheduler.ts';
import { createFreshDatabase, type FreshDatabase } from '../helpers/testDatabase.ts';

let fresh: FreshDatabase;
beforeAll(async () => {
  fresh = await createFreshDatabase();
  await migrateToLatest(fresh.db);
});
afterAll(() => fresh.drop());
beforeEach(async () => {
  await fresh.db.deleteFrom('job_state').execute();
});

const T0 = new Date('2026-11-14T10:00:00.000Z');
const MINUTE = 60_000;

function fakeClock(start: Date = T0) {
  let current = start.getTime();
  return {
    now: () => new Date(current),
    advance: (ms: number) => {
      current += ms;
    },
  };
}

type LoggedLine = { level: string; obj: Record<string, unknown>; msg: string };

function captureLog(): { lines: LoggedLine[]; log: SchedulerLogger } {
  const lines: LoggedLine[] = [];
  const at =
    (level: string) =>
    (obj: object, msg: string): void => {
      lines.push({ level, obj: obj as Record<string, unknown>, msg });
    };
  return {
    lines,
    log: { debug: at('debug'), info: at('info'), warn: at('warn'), error: at('error') },
  };
}

function countingJob(name: string, intervalMs: number) {
  const runs: Date[] = [];
  const job: Job = {
    name,
    intervalMs,
    run: async ({ now }) => {
      runs.push(now);
    },
  };
  return { job, runs };
}

async function jobState(name: string) {
  return fresh.db
    .selectFrom('job_state')
    .selectAll()
    .where('job_name', '=', name)
    .executeTakeFirst();
}

describe('tick', () => {
  test('runs a job that never ran and records success with the injected clock', async () => {
    const clock = fakeClock();
    const { job, runs } = countingJob('test.a', 5 * MINUTE);
    const scheduler = createScheduler({ db: fresh.db, jobs: [job], now: clock.now });
    const { log } = captureLog();

    await scheduler.tick(log);

    expect(runs).toEqual([T0]);
    expect(await jobState('test.a')).toEqual({
      job_name: 'test.a',
      last_started_at: T0,
      last_finished_at: T0,
      last_status: 'succeeded',
      last_error: null,
    });
    expect(scheduler.lastTickAt()).toEqual(T0);
  });

  test('runs again only once the interval has elapsed since the last start', async () => {
    const clock = fakeClock();
    const { job, runs } = countingJob('test.b', 5 * MINUTE);
    const scheduler = createScheduler({ db: fresh.db, jobs: [job], now: clock.now });
    const { log } = captureLog();

    await scheduler.tick(log);
    clock.advance(5 * MINUTE - 1);
    await scheduler.tick(log);
    expect(runs).toHaveLength(1);

    clock.advance(1);
    await scheduler.tick(log);
    expect(runs.map((d) => d.getTime() - T0.getTime())).toEqual([0, 5 * MINUTE]);
  });

  test('passes db and a logger to the job', async () => {
    const seen: string[] = [];
    const job: Job = {
      name: 'test.ctx',
      intervalMs: MINUTE,
      run: async ({ db, log }) => {
        const row = await db
          .selectFrom('job_state')
          .select('last_status')
          .where('job_name', '=', 'test.ctx')
          .executeTakeFirstOrThrow();
        seen.push(row.last_status ?? 'none');
        log.info({ step: 1 }, 'inside job');
      },
    };
    const { lines, log } = captureLog();
    await createScheduler({ db: fresh.db, jobs: [job], now: fakeClock().now }).tick(log);

    expect(seen).toEqual(['running']);
    expect(lines).toContainEqual({
      level: 'info',
      obj: { job: 'test.ctx', step: 1 },
      msg: 'inside job',
    });
  });

  test('a failing job is recorded and logged; the other jobs still run', async () => {
    const failing: Job = {
      name: 'test.fail',
      intervalMs: MINUTE,
      run: async () => {
        throw new Error('disk on fire');
      },
    };
    const ok = countingJob('test.ok', MINUTE);
    const { lines, log } = captureLog();
    const scheduler = createScheduler({
      db: fresh.db,
      jobs: [failing, ok.job],
      now: fakeClock().now,
    });

    await scheduler.tick(log);

    expect(await jobState('test.fail')).toMatchObject({
      last_status: 'failed',
      last_error: 'disk on fire',
      last_finished_at: T0,
    });
    expect(ok.runs).toHaveLength(1);
    const logged = lines.find((l) => l.level === 'error');
    expect(logged?.msg).toBe('Job failed');
    expect(logged?.obj.job).toBe('test.fail');
  });

  test('very long error messages are shortened in job_state', async () => {
    const failing: Job = {
      name: 'test.long',
      intervalMs: MINUTE,
      run: async () => {
        throw new Error('x'.repeat(5000));
      },
    };
    await createScheduler({ db: fresh.db, jobs: [failing], now: fakeClock().now }).tick(
      captureLog().log,
    );
    expect((await jobState('test.long'))?.last_error).toHaveLength(2000);
  });

  test('a job left "running" by a crash runs again when it is due', async () => {
    await fresh.db
      .insertInto('job_state')
      .values({
        job_name: 'test.crash',
        last_started_at: new Date(T0.getTime() - 10 * MINUTE),
        last_status: 'running',
      })
      .execute();
    const { job, runs } = countingJob('test.crash', 5 * MINUTE);
    await createScheduler({ db: fresh.db, jobs: [job], now: fakeClock().now }).tick(
      captureLog().log,
    );
    expect(runs).toHaveLength(1);
    expect((await jobState('test.crash'))?.last_status).toBe('succeeded');
  });

  test('overlapping ticks run each job once', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let runs = 0;
    const slow: Job = {
      name: 'test.slow',
      intervalMs: MINUTE,
      run: async () => {
        runs += 1;
        await gate;
      },
    };
    const scheduler = createScheduler({ db: fresh.db, jobs: [slow], now: fakeClock().now });
    const { log } = captureLog();
    const first = scheduler.tick(log);
    const second = scheduler.tick(log);
    release();
    await Promise.all([first, second]);
    expect(runs).toBe(1);
  });

  test('two schedulers on one database claim a due job only once', async () => {
    const a = countingJob('test.shared', MINUTE);
    const b = countingJob('test.shared', MINUTE);
    const clock = fakeClock();
    const { log } = captureLog();
    await Promise.all([
      createScheduler({ db: fresh.db, jobs: [a.job], now: clock.now }).tick(log),
      createScheduler({ db: fresh.db, jobs: [b.job], now: clock.now }).tick(log),
    ]);
    expect(a.runs.length + b.runs.length).toBe(1);
  });

  test('a clock behind the last start does not run the job', async () => {
    await fresh.db
      .insertInto('job_state')
      .values({ job_name: 'test.future', last_started_at: new Date(T0.getTime() + MINUTE) })
      .execute();
    const { job, runs } = countingJob('test.future', MINUTE);
    await createScheduler({ db: fresh.db, jobs: [job], now: fakeClock().now }).tick(
      captureLog().log,
    );
    expect(runs).toEqual([]);
  });

  test('rejects duplicate job names and non-positive intervals', () => {
    const { job } = countingJob('dup', MINUTE);
    expect(() => createScheduler({ db: fresh.db, jobs: [job, job], now: fakeClock().now })).toThrow(
      'Duplicate job name: dup',
    );
    expect(() =>
      createScheduler({ db: fresh.db, jobs: [{ ...job, intervalMs: 0 }], now: fakeClock().now }),
    ).toThrow('Job dup: intervalMs must be a positive number');
  });
});

describe('start / stop', () => {
  test('ticks immediately and then every tickMs until stopped', async () => {
    const { job, runs } = countingJob('test.timer', 1);
    let fakeNow = T0.getTime();
    const scheduler = createScheduler({
      db: fresh.db,
      jobs: [job],
      // Each tick sees a later time, so the 1 ms job is due every tick.
      now: () => {
        fakeNow += MINUTE;
        return new Date(fakeNow);
      },
      tickMs: 20,
    });
    expect(scheduler.lastTickAt()).toBeNull();

    scheduler.start(captureLog().log);
    await expect.poll(() => runs.length, { timeout: 5000 }).toBeGreaterThanOrEqual(3);
    await scheduler.stop();

    const afterStop = runs.length;
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(runs.length).toBe(afterStop);
    expect(scheduler.lastTickAt()).not.toBeNull();
  });

  test('stop() waits for a running tick to finish', async () => {
    let finished = false;
    const slow: Job = {
      name: 'test.slowstop',
      intervalMs: MINUTE,
      run: async () => {
        await new Promise((resolve) => setTimeout(resolve, 100));
        finished = true;
      },
    };
    const scheduler = createScheduler({ db: fresh.db, jobs: [slow], now: fakeClock().now });
    scheduler.start(captureLog().log);
    await expect.poll(async () => (await jobState('test.slowstop'))?.last_status).toBe('running');
    await scheduler.stop();
    expect(finished).toBe(true);
  });

  test('an error outside a job (e.g. database down) is logged and does not stop the loop', async () => {
    const { job } = countingJob('test.dbdown', MINUTE);
    const { lines, log } = captureLog();
    const broken = createScheduler({
      db: fresh.db,
      jobs: [job],
      now: () => {
        throw new Error('clock broke');
      },
      tickMs: 20,
    });
    broken.start(log);
    await expect
      .poll(() => lines.filter((l) => l.msg === 'Scheduler tick failed').length)
      .toBeGreaterThanOrEqual(2);
    await broken.stop();
  });
});

describe('system.heartbeat', () => {
  test('is a 5-minute job that runs and logs at debug level', async () => {
    expect(heartbeatJob.name).toBe('system.heartbeat');
    expect(heartbeatJob.intervalMs).toBe(5 * MINUTE);
    const { lines, log } = captureLog();
    await createScheduler({ db: fresh.db, jobs: [heartbeatJob], now: fakeClock().now }).tick(log);
    expect((await jobState('system.heartbeat'))?.last_status).toBe('succeeded');
    expect(lines).toContainEqual({
      level: 'debug',
      obj: { job: 'system.heartbeat' },
      msg: 'Scheduler heartbeat',
    });
  });
});
