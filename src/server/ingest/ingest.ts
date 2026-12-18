// The one ingestion function behind REST and MQTT (docs/contracts/iot.md, DECISIONS B-07,
// B-87, B-90). It checks every reading set, stores what passes and reports the rest:
//
// - assets must be active and, for an API key, in one of the key's sites; anything else is
//   `ASSET_UNKNOWN`, so a key cannot probe other sites;
// - sensors must be active and configured on the asset; values finite; instants within the
//   accepted window (rules in `shared/domain/ingest.ts`);
// - a reading already stored for a sensor and instant is a duplicate: ignored, first wins;
// - the newest in-order reading per sensor becomes its latest value.
//
// One transaction and one INSERT per call. Readings are not audited (B-66). The in-order
// readings then drive the sensors' rules in the same transaction (src/server/rules/evaluate.ts).

import { sql } from 'kysely';
import {
  checkReadingTime,
  type IotSettings,
  isReadingValue,
  latestInOrder,
  normalizeAssetCode,
  normalizeSensorKey,
  parseInstant,
  type ReadingRejection,
} from '../../shared/domain/ingest.ts';
import type { IngestResult, ReadingSet, RejectedReading } from '../../shared/schemas/ingest.ts';
import type { Db } from '../db/connection.ts';
import { evaluateRules } from '../rules/evaluate.ts';

/** Who sends: an API key limited to its sites, or the external broker (no site scope, §3.3). */
export type IngestSource = { site_ids: readonly string[] } | { site_ids: null };

export type IngestContext = { db: Db; now: Date; settings: IotSettings };

type Candidate = { sensor_id: string; at: Date; value: number };

const MESSAGES: Record<ReadingRejection, (asset: string, sensor: string | null) => string> = {
  ASSET_UNKNOWN: (asset) => `No active asset ${asset} in the sites of this key.`,
  SENSOR_UNKNOWN: (asset, sensor) => `Sensor "${sensor}" is not configured on asset ${asset}.`,
  VALUE_INVALID: () => 'The value is not a finite number.',
  AT_INVALID: () => '"at" is not an RFC 3339 date-time with an offset or Z.',
  AT_IN_FUTURE: () => '"at" is more than 5 minutes ahead of the server clock.',
  AT_TOO_OLD: () => '"at" is older than the raw-retention window.',
  TOPIC_INVALID: () => 'The topic does not have the form <prefix>/<asset>[/<sensor>].',
  PAYLOAD_INVALID: () => 'The payload is not a number or a valid reading set.',
  RATE_LIMITED: () => 'The key exceeded its rate; the message was dropped.',
};

export async function ingest(
  ctx: IngestContext,
  source: IngestSource,
  sets: readonly ReadingSet[],
): Promise<IngestResult> {
  return ctx.db.transaction().execute((trx) => ingestIn(trx, ctx, source, sets));
}

/**
 * `ingest()` inside the caller's transaction, for a caller that writes more in it (a meter
 * reading entered by a user and its audit event, B-99).
 */
export async function ingestIn(
  trx: Db,
  ctx: IngestContext,
  source: IngestSource,
  sets: readonly ReadingSet[],
): Promise<IngestResult> {
  const rejected: RejectedReading[] = [];
  const reject = (
    index: number,
    asset: string,
    sensor: string | null,
    at: string,
    code: ReadingRejection,
  ) => rejected.push({ index, asset, sensor, at, code, message: MESSAGES[code](asset, sensor) });

  const codes = [
    ...new Set(sets.map((s) => normalizeAssetCode(s.asset)).filter((c) => c !== null)),
  ];
  // A key without sites finds nothing (authenticateApiKey refuses such keys anyway).
  const searchable = codes.length > 0 && (source.site_ids === null || source.site_ids.length > 0);

  let assets: { id: string; code: string }[] = [];
  if (searchable) {
    let assetQuery = trx
      .selectFrom('assets')
      .select(['id', 'code'])
      .where('code', 'in', codes)
      .where('archived_at', 'is', null);
    if (source.site_ids !== null) assetQuery = assetQuery.where('site_id', 'in', source.site_ids);
    assets = await assetQuery.execute();
  }
  const assetByCode = new Map(assets.map((a) => [a.code, a.id]));
  const sensors =
    assets.length === 0
      ? []
      : await trx
          .selectFrom('sensors')
          .select(['id', 'asset_id', 'sensor_key', 'last_at'])
          .where(
            'asset_id',
            'in',
            assets.map((a) => a.id),
          )
          .where('archived_at', 'is', null)
          .execute();
  const sensorByKey = new Map(sensors.map((s) => [`${s.asset_id}\n${s.sensor_key}`, s]));

  // Check every set and reading; keep the first value per sensor and instant.
  const candidates = new Map<string, Candidate>();
  // Every reading sent is accepted, a duplicate, or refused (on its own or with its set).
  let total = 0;
  let refused = 0;
  for (const [index, set] of sets.entries()) {
    const readings = Object.entries(set.readings);
    total += readings.length;
    const code = normalizeAssetCode(set.asset);
    const shownAsset = code ?? set.asset;
    const at = set.at === undefined ? ctx.now : parseInstant(set.at);
    const shownAt = at?.toISOString() ?? (set.at as string);
    const assetId = code === null ? undefined : assetByCode.get(code);
    const setProblem: ReadingRejection | null =
      assetId === undefined
        ? 'ASSET_UNKNOWN'
        : at === null
          ? 'AT_INVALID'
          : checkReadingTime(at, ctx.now, ctx.settings);
    if (setProblem !== null || assetId === undefined || at === null) {
      reject(index, shownAsset, null, shownAt, setProblem ?? 'ASSET_UNKNOWN');
      refused += readings.length;
      continue;
    }
    for (const [rawKey, value] of readings) {
      const key = normalizeSensorKey(rawKey);
      const sensor = key === null ? undefined : sensorByKey.get(`${assetId}\n${key}`);
      if (sensor === undefined) {
        reject(index, shownAsset, key ?? rawKey, shownAt, 'SENSOR_UNKNOWN');
        refused += 1;
      } else if (!isReadingValue(value)) {
        reject(index, shownAsset, key, shownAt, 'VALUE_INVALID');
        refused += 1;
      } else {
        const id = `${sensor.id}\n${at.getTime()}`;
        if (!candidates.has(id)) candidates.set(id, { sensor_id: sensor.id, at, value });
      }
    }
  }

  // Sorted, so concurrent calls lock index entries and sensors in the same order.
  const rows = [...candidates.values()].sort(
    (a, b) => a.sensor_id.localeCompare(b.sensor_id) || a.at.getTime() - b.at.getTime(),
  );
  let inserted: Candidate[] = [];
  if (rows.length > 0) {
    const result = await sql<{ sensor_id: string; at: Date; value: number }>`
        insert into readings (sensor_id, at, value)
        select * from unnest(
          ${rows.map((r) => r.sensor_id)}::uuid[],
          ${rows.map((r) => r.at)}::timestamptz[],
          ${rows.map((r) => r.value)}::float8[]
        )
        on conflict (sensor_id, at) do nothing
        returning sensor_id, at, value
      `.execute(trx);
    inserted = result.rows;
  }

  // One update per sensor that got readings, in id order: its rollups are stale from its
  // earliest new reading on (B-92), and its newest in-order reading becomes the latest value.
  const lastAt = new Map(sensors.map((s) => [s.id, s.last_at]));
  const latest = latestInOrder(inserted, lastAt);
  const earliest = new Map<string, Date>();
  for (const r of inserted) {
    const seen = earliest.get(r.sensor_id);
    if (!seen || r.at.getTime() < seen.getTime()) earliest.set(r.sensor_id, r.at);
  }
  for (const sensorId of [...earliest.keys()].sort()) {
    const from = earliest.get(sensorId) as Date;
    const newest = latest.get(sensorId);
    // The latest value is guarded again in SQL: a concurrent call may have stored a newer one.
    const newer = newest
      ? sql<boolean>`(last_at is null or last_at < ${newest.at})`
      : sql<boolean>`false`;
    await trx
      .updateTable('sensors')
      .set({
        rollup_from: sql<Date>`least(coalesce(rollup_from, ${from}), ${from})`,
        last_value: sql<
          number | null
        >`case when ${newer} then ${newest?.value ?? null}::float8 else last_value end`,
        last_at: sql<Date | null>`case when ${newer} then ${newest?.at ?? null}::timestamptz else last_at end`,
      })
      .where('id', '=', sensorId)
      .execute();
  }

  // In-order readings drive the sensors' rules in this transaction (ARCHITECTURE §11,
  // B-96); later or earlier ones are stored only (contracts/iot.md §1.4).
  await evaluateRules(
    trx,
    ctx.now,
    inserted.filter((r) => {
      const previous = lastAt.get(r.sensor_id);
      return !previous || r.at.getTime() > previous.getTime();
    }),
  );

  return {
    accepted: inserted.length,
    duplicates: total - refused - inserted.length,
    rejected,
  };
}
