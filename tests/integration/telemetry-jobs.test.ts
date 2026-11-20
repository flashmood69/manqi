// Telemetry jobs (PRD IOT-07; ARCHITECTURE §11, §12; DECISIONS B-92): pending rollups marked
// by ingestion, `telemetry.rollup` checked against the raw readings, and
// `telemetry.retention` deleting old raw readings in chunks.

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { ingest } from '../../src/server/ingest/ingest.ts';
import type { SchedulerLogger } from '../../src/server/jobs/scheduler.ts';
import {
  runRetention,
  runRollup,
  telemetryRetentionJob,
  telemetryRollupJob,
} from '../../src/server/jobs/telemetry.ts';
import { DEFAULT_IOT_SETTINGS } from '../../src/shared/domain/ingest.ts';
import type { ReadingSet } from '../../src/shared/schemas/ingest.ts';
import { insertAsset, insertSensor, insertSite } from '../factories.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

const NOW = new Date('2026-11-20T12:00:00.000Z');

let t: TestApp;
let site: { id: string };
const lines: { level: string; obj: object; msg: string }[] = [];
const log: SchedulerLogger = {
  debug: (obj, msg) => lines.push({ level: 'debug', obj, msg }),
  info: (obj, msg) => lines.push({ level: 'info', obj, msg }),
  warn: (obj, msg) => lines.push({ level: 'warn', obj, msg }),
  error: (obj, msg) => lines.push({ level: 'error', obj, msg }),
};

beforeAll(async () => {
  t = await createTestApp({ now: () => NOW });
  site = await insertSite(t.db, { code: 'TJ' });
});
afterAll(() => t.close());

async function sensor(code: string) {
  const asset = await insertAsset(t.db, { site_id: site.id, code });
  return insertSensor(t.db, { site_id: site.id, asset_id: asset.id, sensor_key: 'v' });
}

/** Ingests `values` as `[iso, value]` for the sensor `v` of asset `code`. */
function send(code: string, values: [string, number][], now = NOW) {
  const sets: ReadingSet[] = values.map(([at, v]) => ({ asset: code, at, readings: { v } }));
  return ingest({ db: t.db, now, settings: DEFAULT_IOT_SETTINGS }, { site_ids: null }, sets);
}

async function rollupFrom(id: string) {
  const row = await t.db
    .selectFrom('sensors')
    .select('rollup_from')
    .where('id', '=', id)
    .executeTakeFirstOrThrow();
  return row.rollup_from?.toISOString() ?? null;
}

async function rollupsOf(id: string) {
  const rows = await t.db
    .selectFrom('reading_rollups')
    .select(['period', 'bucket_at', 'min', 'max', 'sum', 'count'])
    .where('sensor_id', '=', id)
    .orderBy('period')
    .orderBy('bucket_at')
    .execute();
  return rows.map((r) => [r.period, r.bucket_at.toISOString(), r.min, r.max, r.sum, r.count]);
}

describe('pending rollups (sensors.rollup_from)', () => {
  test('ingestion marks the earliest new reading; an earlier one lowers it, duplicates do not', async () => {
    const s = await sensor('TJ-MARK');
    expect(await rollupFrom(s.id)).toBeNull();
    await send('TJ-MARK', [
      ['2026-11-20T10:30:00Z', 1],
      ['2026-11-20T10:10:00Z', 2],
    ]);
    expect(await rollupFrom(s.id)).toBe('2026-11-20T10:10:00.000Z');
    await send('TJ-MARK', [['2026-11-20T11:00:00Z', 3]]);
    expect(await rollupFrom(s.id)).toBe('2026-11-20T10:10:00.000Z');
    await send('TJ-MARK', [['2026-11-19T08:00:00Z', 4]]);
    expect(await rollupFrom(s.id)).toBe('2026-11-19T08:00:00.000Z');
    // A duplicate stores nothing, so it marks nothing after the job cleared the mark.
    await runRollup({ db: t.db, now: NOW, log });
    expect(await rollupFrom(s.id)).toBeNull();
    await send('TJ-MARK', [['2026-11-19T08:00:00Z', 9]]);
    expect(await rollupFrom(s.id)).toBeNull();
  });
});

describe('telemetry.rollup', () => {
  test('hourly buckets match the raw readings; days are built from hours (UTC); re-running changes nothing', async () => {
    expect(telemetryRollupJob).toMatchObject({ name: 'telemetry.rollup', intervalMs: 300_000 });
    const s = await sensor('TJ-ROLL');
    await send('TJ-ROLL', [
      ['2026-11-19T23:10:00Z', 5],
      ['2026-11-19T23:50:00Z', 7],
      // Another zone's offset is still the UTC hour 00:00 of the 20th.
      ['2026-11-20T01:20:00+01:00', 1],
      ['2026-11-20T00:40:00Z', 3],
      ['2026-11-20T11:59:59.999Z', -2.5],
    ]);
    lines.length = 0;
    await runRollup({ db: t.db, now: NOW, log });
    const expected = [
      ['day', '2026-11-19T00:00:00.000Z', 5, 7, 12, 2],
      ['day', '2026-11-20T00:00:00.000Z', -2.5, 3, 1.5, 3],
      ['hour', '2026-11-19T23:00:00.000Z', 5, 7, 12, 2],
      ['hour', '2026-11-20T00:00:00.000Z', 1, 3, 4, 2],
      ['hour', '2026-11-20T11:00:00.000Z', -2.5, -2.5, -2.5, 1],
    ];
    expect(await rollupsOf(s.id)).toEqual(expected);
    expect(await rollupFrom(s.id)).toBeNull();
    expect(lines).toContainEqual({
      level: 'info',
      obj: expect.objectContaining({ sensors: expect.any(Number) }),
      msg: 'Sensor rollups updated',
    });

    // Nothing pending: nothing changes.
    await runRollup({ db: t.db, now: NOW, log });
    expect(await rollupsOf(s.id)).toEqual(expected);
  });

  test('a late backlog is rolled up too, also for hours already rolled up', async () => {
    const s = await sensor('TJ-LATE');
    await send('TJ-LATE', [['2026-11-20T09:15:00Z', 10]]);
    await runRollup({ db: t.db, now: NOW, log });
    // A gateway back online sends what it buffered: older hours, and the same hour again.
    await send('TJ-LATE', [
      ['2026-11-18T09:15:00Z', 1],
      ['2026-11-20T09:45:00Z', 20],
    ]);
    await runRollup({ db: t.db, now: NOW, log });
    expect(await rollupsOf(s.id)).toEqual([
      ['day', '2026-11-18T00:00:00.000Z', 1, 1, 1, 1],
      ['day', '2026-11-20T00:00:00.000Z', 10, 20, 30, 2],
      ['hour', '2026-11-18T09:00:00.000Z', 1, 1, 1, 1],
      ['hour', '2026-11-20T09:00:00.000Z', 10, 20, 30, 2],
    ]);
  });

  test('a sensor that fails stays pending; the others are rolled up; the run fails', async () => {
    const bad = await sensor('TJ-BAD');
    const good = await sensor('TJ-GOOD');
    // Finite readings whose sum is not: the rollup row's CHECK refuses it.
    await send('TJ-BAD', [
      ['2026-11-20T08:10:00Z', 1e308],
      ['2026-11-20T08:20:00Z', 1e308],
    ]);
    await send('TJ-GOOD', [['2026-11-20T08:10:00Z', 1]]);
    lines.length = 0;
    await expect(runRollup({ db: t.db, now: NOW, log })).rejects.toThrow(
      '1 sensor rollup(s) failed',
    );
    expect(await rollupFrom(bad.id)).toBe('2026-11-20T08:10:00.000Z');
    expect(await rollupFrom(good.id)).toBeNull();
    expect((await rollupsOf(good.id)).length).toBe(2);
    expect(lines).toContainEqual({
      level: 'error',
      obj: expect.objectContaining({ sensor_id: bad.id }),
      msg: 'Sensor rollup failed',
    });
    // Leave the database clean for the other tests.
    await t.db.deleteFrom('readings').where('sensor_id', '=', bad.id).execute();
    await t.db.updateTable('sensors').set({ rollup_from: null }).where('id', '=', bad.id).execute();
  });
});

describe('telemetry.retention', () => {
  test('deletes raw readings older than 92 days in chunks; keeps rollups and pending readings', async () => {
    expect(telemetryRetentionJob).toMatchObject({
      name: 'telemetry.retention',
      intervalMs: 86_400_000,
    });
    const s = await sensor('TJ-OLD');
    const pending = await sensor('TJ-PEND');
    const day = 86_400_000;
    // Stored directly: ingestion refuses readings this old.
    const ages = [100, 95, 93, 92.5, 92, 91, 30, 1];
    await t.db
      .insertInto('readings')
      .values(
        ages.map((d, i) => ({ sensor_id: s.id, at: new Date(NOW.getTime() - d * day), value: i })),
      )
      .execute();
    await t.db
      .insertInto('reading_rollups')
      .values({
        sensor_id: s.id,
        period: 'day',
        bucket_at: new Date('2026-08-01T00:00:00Z'),
        min: 1,
        max: 1,
        sum: 1,
        count: 1,
      })
      .execute();
    // A sensor whose rollups are still pending keeps the readings they need.
    await t.db
      .insertInto('readings')
      .values({ sensor_id: pending.id, at: new Date(NOW.getTime() - 99 * day), value: 1 })
      .execute();
    await t.db
      .updateTable('sensors')
      .set({ rollup_from: new Date(NOW.getTime() - 99 * day) })
      .where('id', '=', pending.id)
      .execute();

    lines.length = 0;
    await runRetention({ db: t.db, now: NOW, log }, 2);
    const left = await t.db
      .selectFrom('readings')
      .select('at')
      .where('sensor_id', '=', s.id)
      .orderBy('at')
      .execute();
    // Older than 92 days (90 + the 2-day margin) is gone; exactly 92 days is kept.
    expect(left.map((r) => (NOW.getTime() - r.at.getTime()) / day)).toEqual([92, 91, 30, 1]);
    expect((await rollupsOf(s.id)).length).toBe(1);
    const kept = await t.db
      .selectFrom('readings')
      .select('at')
      .where('sensor_id', '=', pending.id)
      .execute();
    expect(kept).toHaveLength(1);
    expect(lines).toContainEqual({
      level: 'info',
      obj: { deleted: 4, before: '2026-08-20T12:00:00.000Z' },
      msg: 'Old raw readings deleted',
    });

    // Nothing old left: a second run deletes nothing and logs nothing.
    lines.length = 0;
    await telemetryRetentionJob.run({ db: t.db, now: NOW, log });
    expect(lines).toEqual([]);
  });
});
