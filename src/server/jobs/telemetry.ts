// Telemetry jobs (ARCHITECTURE §11, §12; PRD IOT-07; DECISIONS B-88, B-92).
//
// `telemetry.rollup` (every 5 minutes): for each sensor whose rollups are stale
// (`sensors.rollup_from`, lowered by ingest()), one transaction with the sensor row locked
// recomputes its hourly buckets from the raw readings from `rollup_from` on, then its daily
// buckets from those hours, and clears `rollup_from`. Buckets are UTC hours and UTC days
// (B-92). Re-running changes nothing; a sensor that fails is logged and stays pending, the
// others go on, and the run ends `failed`.
//
// `telemetry.retention` (daily): deletes raw readings older than the retention window plus a
// margin (`retentionCutoff()`), in chunks of short statements so no long lock or transaction
// builds up. Readings that are not rolled up yet are kept. Rollups are kept forever.

import { sql } from 'kysely';
import { DEFAULT_IOT_SETTINGS, retentionCutoff } from '../../shared/domain/ingest.ts';
import type { Job, JobContext } from './scheduler.ts';

export async function runRollup({ db, log }: JobContext): Promise<void> {
  const pending = await db
    .selectFrom('sensors')
    .select('id')
    .where('rollup_from', 'is not', null)
    .orderBy('id')
    .execute();
  let rolled = 0;
  let failed = 0;
  for (const { id } of pending) {
    try {
      await db.transaction().execute(async (trx) => {
        // Locked: ingest() waits to add readings (its foreign key check) and to move
        // `rollup_from`, so nothing it stores is missed when the mark is cleared below.
        const sensor = await trx
          .selectFrom('sensors')
          .select('rollup_from')
          .where('id', '=', id)
          .forUpdate()
          .executeTakeFirst();
        if (!sensor?.rollup_from) return;
        const from = sensor.rollup_from;
        await sql`
          insert into reading_rollups (sensor_id, period, bucket_at, min, max, sum, count)
          select sensor_id, 'hour', date_trunc('hour', at, 'UTC'),
                 min(value), max(value), sum(value), count(*)::int
          from readings
          where sensor_id = ${id} and at >= date_trunc('hour', ${from}::timestamptz, 'UTC')
          group by sensor_id, date_trunc('hour', at, 'UTC')
          on conflict (sensor_id, period, bucket_at) do update
            set min = excluded.min, max = excluded.max, sum = excluded.sum, count = excluded.count
        `.execute(trx);
        await sql`
          insert into reading_rollups (sensor_id, period, bucket_at, min, max, sum, count)
          select sensor_id, 'day', date_trunc('day', bucket_at, 'UTC'),
                 min(min), max(max), sum(sum), sum(count)::int
          from reading_rollups
          where sensor_id = ${id} and period = 'hour'
            and bucket_at >= date_trunc('day', ${from}::timestamptz, 'UTC')
          group by sensor_id, date_trunc('day', bucket_at, 'UTC')
          on conflict (sensor_id, period, bucket_at) do update
            set min = excluded.min, max = excluded.max, sum = excluded.sum, count = excluded.count
        `.execute(trx);
        await trx.updateTable('sensors').set({ rollup_from: null }).where('id', '=', id).execute();
      });
      rolled += 1;
    } catch (err) {
      failed += 1;
      log.error({ err, sensor_id: id }, 'Sensor rollup failed');
    }
  }
  if (rolled > 0) log.info({ sensors: rolled }, 'Sensor rollups updated');
  if (failed > 0) throw new Error(`${failed} sensor rollup(s) failed`);
}

/** Rows deleted per statement. */
export const RETENTION_CHUNK = 10_000;

export async function runRetention(
  { db, now, log }: JobContext,
  chunk = RETENTION_CHUNK,
): Promise<void> {
  const cutoff = retentionCutoff(now, DEFAULT_IOT_SETTINGS);
  let deleted = 0;
  for (;;) {
    // The BRIN index on `at` finds old rows; a sensor still pending since before a reading
    // keeps that reading until its rollups include it.
    const result = await sql`
      delete from readings
      where ctid in (
        select r.ctid from readings r
        where r.at < ${cutoff}
          and not exists (
            select 1 from sensors s where s.id = r.sensor_id and s.rollup_from <= r.at
          )
        limit ${chunk}
      )
    `.execute(db);
    const count = Number(result.numAffectedRows ?? 0n);
    deleted += count;
    if (count < chunk) break;
  }
  if (deleted > 0) log.info({ deleted, before: cutoff.toISOString() }, 'Old raw readings deleted');
}

export const telemetryRollupJob: Job = {
  name: 'telemetry.rollup',
  intervalMs: 5 * 60_000,
  run: runRollup,
};

export const telemetryRetentionJob: Job = {
  name: 'telemetry.retention',
  intervalMs: 24 * 60 * 60_000,
  run: (ctx) => runRetention(ctx),
};
