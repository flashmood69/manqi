// Sensors configured on assets (PRD IOT-01, IOT-02, IOT-06; DECISIONS B-87, B-88, B-89). Staff
// of the asset's site read them (`sensors.view`); its Admins and Managers add, change, archive
// and restore them (`sensors.manage`). Ingestion (M12) accepts readings only for active
// sensors of active assets. A sensor's key never changes; its unit and kind are fixed once it
// has readings or rollups, because the stored history is in them.

import { type Selectable, sql } from 'kysely';
import { DEFAULT_IOT_SETTINGS } from '../../../shared/domain/ingest.ts';
import { can } from '../../../shared/domain/permissions.ts';
import { type SeriesRange, seriesWindow } from '../../../shared/domain/telemetry.ts';
import { AppError } from '../../../shared/errors.ts';
import { newId } from '../../../shared/ids.ts';
import type { SessionUser } from '../../../shared/schemas/auth.ts';
import type { ListResponse } from '../../../shared/schemas/common.ts';
import type {
  CreateSensor,
  MeterReadingInput,
  Sensor,
  SensorListQuery,
  SensorSeries,
  UpdateSensor,
} from '../../../shared/schemas/telemetry.ts';
import { audit, userActor } from '../../audit.ts';
import type { Db } from '../../db/connection.ts';
import { isUniqueViolation } from '../../db/errors.ts';
import type { SensorsTable } from '../../db/schema.ts';
import { likeContains } from '../../db/sql.ts';
import { siteScope } from '../../http/authorize.ts';
import { ingestIn } from '../../ingest/ingest.ts';
import { resetRule } from '../../rules/reset.ts';

export type SensorsContext = { db: Db; now: Date; user: SessionUser };

type SensorRow = Selectable<SensorsTable> & { asset_code: string; has_readings: boolean };

function notFound(id: string): AppError {
  return new AppError('NOT_FOUND', 'Sensor not found.', { id });
}

export function keyTaken(key: string): AppError {
  return new AppError(
    'CODE_TAKEN',
    `The asset already has a sensor with the key ${key} (possibly an archived one).`,
    { sensor_key: key },
  );
}

export function hasReadings(id: string): AppError {
  return new AppError(
    'SENSOR_HAS_READINGS',
    'The sensor has readings in its current unit and kind, so they cannot change.',
    { id },
  );
}

/** Whether the sensor has stored history: raw readings or rollups (B-89). */
export function hasReadingsSql(sensorId: string | ReturnType<typeof sql.ref>) {
  const id = typeof sensorId === 'string' ? sql`${sensorId}::uuid` : sensorId;
  return sql<boolean>`(exists (select 1 from readings r where r.sensor_id = ${id})
    or exists (select 1 from reading_rollups ru where ru.sensor_id = ${id}))`;
}

function sensorsWithAsset(db: Db) {
  return db
    .selectFrom('sensors as s')
    .innerJoin('assets as a', 'a.id', 's.asset_id')
    .selectAll('s')
    .select('a.code as asset_code')
    .select(hasReadingsSql(sql.ref('s.id')).as('has_readings'));
}

function toSensor(row: SensorRow): Sensor {
  return {
    id: row.id,
    site_id: row.site_id,
    asset_id: row.asset_id,
    asset_code: row.asset_code,
    sensor_key: row.sensor_key,
    unit: row.unit,
    kind: row.kind,
    last_value: row.last_value,
    last_at: row.last_at?.toISOString() ?? null,
    has_readings: row.has_readings,
    version: row.version,
    archived_at: row.archived_at?.toISOString() ?? null,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

async function readSensor(db: Db, id: string): Promise<Sensor> {
  const row = await sensorsWithAsset(db).where('s.id', '=', id).executeTakeFirstOrThrow();
  return toSensor(row);
}

/** The asset if the user may do `action` in its site; otherwise 404. */
async function assetFor(
  ctx: SensorsContext,
  db: Db,
  id: string,
  action: 'sensors.view' | 'sensors.manage',
  lock = false,
): Promise<{ id: string; site_id: string; code: string; archived_at: Date | null }> {
  let query = db
    .selectFrom('assets')
    .select(['id', 'site_id', 'code', 'archived_at'])
    .where('id', '=', id);
  if (lock) query = query.forShare();
  const asset = await query.executeTakeFirst();
  if (!asset || !can(ctx.user, action, { site_id: asset.site_id })) {
    throw new AppError('NOT_FOUND', 'Asset not found.', { id });
  }
  return asset;
}

/**
 * The sensor, locked, if the user manages its site; otherwise 404. `FOR UPDATE` also makes a
 * concurrent reading insert wait (its foreign key check takes `FOR KEY SHARE`), so the
 * "has readings" check below stays true until the change commits.
 */
async function lockSensor(ctx: SensorsContext, trx: Db, id: string) {
  const row = await trx
    .selectFrom('sensors')
    .selectAll()
    .where('id', '=', id)
    .forUpdate()
    .executeTakeFirst();
  if (!row || !can(ctx.user, 'sensors.manage', { site_id: row.site_id })) throw notFound(id);
  return row;
}

/** The asset's sensors ordered by key; archived ones only on request. */
export async function listAssetSensors(
  ctx: SensorsContext,
  assetId: string,
  options: { include_archived: boolean },
): Promise<ListResponse<Sensor>> {
  const asset = await assetFor(ctx, ctx.db, assetId, 'sensors.view');
  let query = sensorsWithAsset(ctx.db).where('s.asset_id', '=', asset.id);
  if (!options.include_archived) query = query.where('s.archived_at', 'is', null);
  const rows = await query.orderBy('s.sensor_key').orderBy('s.id').execute();
  return { items: rows.map(toSensor), total: rows.length };
}

/**
 * Sensors of the user's sites, ordered by asset code and key; `q` searches both. Without
 * `include_archived`, archived sensors and the sensors of archived assets are left out.
 */
export async function listSensors(
  ctx: SensorsContext,
  query: SensorListQuery,
): Promise<ListResponse<Sensor>> {
  const scope = siteScope(ctx.user);
  let base = ctx.db.selectFrom('sensors as s').innerJoin('assets as a', 'a.id', 's.asset_id');
  if (scope !== null) {
    base =
      scope.length === 0 ? base.where(sql<boolean>`false`) : base.where('s.site_id', 'in', scope);
  }
  if (query.site_id !== undefined) base = base.where('s.site_id', '=', query.site_id);
  if (!query.include_archived) {
    base = base.where('s.archived_at', 'is', null).where('a.archived_at', 'is', null);
  }
  if (query.q) {
    const pattern = likeContains(query.q);
    base = base.where((eb) =>
      eb.or([eb('a.code', 'ilike', pattern), eb('s.sensor_key', 'ilike', pattern)]),
    );
  }
  const { total } = await base
    .select((eb) => eb.fn.countAll<number>().as('total'))
    .executeTakeFirstOrThrow();
  const rows = await base
    .selectAll('s')
    .select('a.code as asset_code')
    .select(hasReadingsSql(sql.ref('s.id')).as('has_readings'))
    .orderBy('a.code')
    .orderBy('s.sensor_key')
    .orderBy('s.id')
    .limit(query.limit)
    .offset(query.offset)
    .execute();
  return { items: rows.map(toSensor), total };
}

/** Adds a sensor to an active asset; a retry with the same `op_id` answers the first sensor. */
export async function createSensor(
  ctx: SensorsContext,
  assetId: string,
  input: CreateSensor,
): Promise<Sensor> {
  try {
    return await ctx.db.transaction().execute(async (trx) => {
      const asset = await assetFor(ctx, trx, assetId, 'sensors.manage', true);
      const existing = await trx
        .selectFrom('sensors')
        .select('id')
        .where('op_id', '=', input.op_id)
        .executeTakeFirst();
      if (existing) return readSensor(trx, existing.id);
      if (asset.archived_at !== null) {
        throw new AppError('ASSET_ARCHIVED', 'The asset is archived. Restore it first.', {
          id: asset.id,
        });
      }
      const row = await trx
        .insertInto('sensors')
        .values({
          id: newId(),
          op_id: input.op_id,
          site_id: asset.site_id,
          asset_id: asset.id,
          sensor_key: input.sensor_key,
          unit: input.unit,
          kind: input.kind,
          created_at: ctx.now,
          updated_at: ctx.now,
        })
        .onConflict((oc) => oc.column('op_id').doNothing())
        .returning('id')
        .executeTakeFirst();
      if (!row) {
        // A concurrent retry with the same op_id won the insert.
        const winner = await trx
          .selectFrom('sensors')
          .select('id')
          .where('op_id', '=', input.op_id)
          .executeTakeFirstOrThrow();
        return readSensor(trx, winner.id);
      }
      await audit(
        trx,
        { now: ctx.now, actor: userActor(ctx.user) },
        {
          action: 'sensor.create',
          entity_type: 'sensor',
          entity_id: row.id,
          site_id: asset.site_id,
          details: {
            asset_id: asset.id,
            asset_code: asset.code,
            sensor_key: input.sensor_key,
            unit: input.unit,
            kind: input.kind,
          },
        },
      );
      return readSensor(trx, row.id);
    });
  } catch (err) {
    if (isUniqueViolation(err, 'sensors_asset_key_key')) throw keyTaken(input.sensor_key);
    throw err;
  }
}

/** Changes unit and kind (`version` must match); refused once the sensor has readings. */
export async function updateSensor(
  ctx: SensorsContext,
  id: string,
  input: UpdateSensor,
): Promise<Sensor> {
  return ctx.db.transaction().execute(async (trx) => {
    const current = await lockSensor(ctx, trx, id);
    if (current.version !== input.version) {
      throw new AppError('VERSION_CONFLICT', 'The sensor was changed by someone else.', {
        current: await readSensor(trx, id),
      });
    }
    const changes: Record<string, { from: unknown; to: unknown }> = {};
    if (input.unit !== undefined && input.unit !== current.unit) {
      changes.unit = { from: current.unit, to: input.unit };
    }
    if (input.kind !== undefined && input.kind !== current.kind) {
      changes.kind = { from: current.kind, to: input.kind };
    }
    if (Object.keys(changes).length === 0) return readSensor(trx, id);
    const { has } = await trx.selectNoFrom(hasReadingsSql(id).as('has')).executeTakeFirstOrThrow();
    if (has) throw hasReadings(id);
    // A meter PM schedule needs a counter (B-99), archived schedules included (they can be
    // restored).
    if (changes.kind && current.kind === 'counter') {
      const schedule = await trx
        .selectFrom('pm_schedules')
        .select('id')
        .where('sensor_id', '=', id)
        .limit(1)
        .executeTakeFirst();
      if (schedule) {
        throw new AppError('SENSOR_IN_USE', 'A meter PM schedule uses this counter.', { id });
      }
    }

    await trx
      .updateTable('sensors')
      .set({
        unit: input.unit ?? current.unit,
        kind: input.kind ?? current.kind,
        version: current.version + 1,
        updated_at: ctx.now,
      })
      .where('id', '=', id)
      .execute();
    await audit(
      trx,
      { now: ctx.now, actor: userActor(ctx.user) },
      {
        action: 'sensor.update',
        entity_type: 'sensor',
        entity_id: id,
        site_id: current.site_id,
        details: { sensor_key: current.sensor_key, changes },
      },
    );
    return readSensor(trx, id);
  });
}

/**
 * Archives or restores; repeating either changes nothing. Readings and rollups are kept;
 * archiving resets the sensor's rules (B-97), which work again after a restore.
 */
export async function setSensorArchived(
  ctx: SensorsContext,
  id: string,
  archived: boolean,
): Promise<Sensor> {
  return ctx.db.transaction().execute(async (trx) => {
    const current = await lockSensor(ctx, trx, id);
    if ((current.archived_at !== null) === archived) return readSensor(trx, id);
    await trx
      .updateTable('sensors')
      .set({
        archived_at: archived ? ctx.now : null,
        version: current.version + 1,
        updated_at: ctx.now,
      })
      .where('id', '=', id)
      .execute();
    // Its rules get no more readings: they are reset and their open alerts cleared (B-97).
    // Locked in id order after the sensor, as ingestion locks them.
    if (archived) {
      const rules = await trx
        .selectFrom('rules')
        .select(['id', 'site_id', 'state', 'pending_since', 'evaluated_at'])
        .where('sensor_id', '=', id)
        .where('archived_at', 'is', null)
        .orderBy('id')
        .forUpdate()
        .execute();
      for (const rule of rules) {
        await resetRule(trx, { now: ctx.now, actor: userActor(ctx.user) }, rule, 'sensor_archived');
      }
    }
    await audit(
      trx,
      { now: ctx.now, actor: userActor(ctx.user) },
      {
        action: archived ? 'sensor.archive' : 'sensor.restore',
        entity_type: 'sensor',
        entity_id: id,
        site_id: current.site_id,
        details: { sensor_key: current.sensor_key },
      },
    );
    return readSensor(trx, id);
  });
}

/**
 * A sensor's history for a chart (B-93): raw readings grouped per minute for 24 h, the hourly
 * rollups for 7 d, the daily rollups for 90 d — one point shape for all, oldest first. Staff of
 * the sensor's site read it, archived sensors included; others get 404.
 */
export async function sensorSeries(
  ctx: SensorsContext,
  id: string,
  range: SeriesRange,
): Promise<SensorSeries> {
  const sensor = await ctx.db
    .selectFrom('sensors')
    .select(['id', 'site_id', 'unit'])
    .where('id', '=', id)
    .executeTakeFirst();
  if (!sensor || !can(ctx.user, 'sensors.view', { site_id: sensor.site_id })) throw notFound(id);
  const window = seriesWindow(range, ctx.now);
  type Row = { at: Date; min: number; max: number; avg: number; count: number };
  const { rows } =
    window.source === 'minute'
      ? await sql<Row>`
          select date_bin('1 minute', at, timestamptz '2000-01-01T00:00:00Z') as at,
                 min(value) as min, max(value) as max, avg(value) as avg, count(*)::int as count
          from readings
          where sensor_id = ${id} and at > ${window.from} and at <= ${window.to}
          group by 1
          order by 1
        `.execute(ctx.db)
      : await sql<Row>`
          select bucket_at as at, min, max, sum / count as avg, count
          from reading_rollups
          where sensor_id = ${id} and period = ${window.source}
            and bucket_at >= ${window.from} and bucket_at <= ${window.to}
          order by bucket_at
        `.execute(ctx.db);
  return {
    sensor_id: sensor.id,
    unit: sensor.unit,
    range,
    from: window.from.toISOString(),
    to: window.to.toISOString(),
    points: rows.map((r) => ({
      at: r.at.toISOString(),
      min: r.min,
      max: r.max,
      avg: r.avg,
      count: r.count,
    })),
  };
}

/**
 * A meter reading entered by a user (B-99): a counter sensor of an active asset, at `at` (the
 * moment the user read it), never below the meter's latest reading. It goes through the same
 * ingestion as devices, so rules and meter PM react to it, and writes `sensor.reading`. A
 * retry with the same `at` finds the reading stored and changes nothing.
 */
export async function recordMeterReading(
  ctx: SensorsContext,
  id: string,
  input: MeterReadingInput,
): Promise<Sensor> {
  return ctx.db.transaction().execute(async (trx) => {
    const sensor = await trx
      .selectFrom('sensors as s')
      .innerJoin('assets as a', 'a.id', 's.asset_id')
      .select([
        's.id',
        's.site_id',
        's.sensor_key',
        's.kind',
        's.last_value',
        's.archived_at',
        'a.code as asset_code',
        'a.archived_at as asset_archived_at',
      ])
      .where('s.id', '=', id)
      .forUpdate(['s'])
      .executeTakeFirst();
    if (!sensor || !can(ctx.user, 'meters.record', { site_id: sensor.site_id })) {
      throw new AppError('NOT_FOUND', 'Sensor not found.', { id });
    }
    const at = new Date(input.at);
    const stored = await trx
      .selectFrom('readings')
      .select('value')
      .where('sensor_id', '=', id)
      .where('at', '=', at)
      .executeTakeFirst();
    if (stored) return readSensor(trx, id);
    if (sensor.archived_at !== null) {
      throw new AppError('SENSOR_ARCHIVED', 'The sensor is archived.', { id });
    }
    if (sensor.asset_archived_at !== null) {
      throw new AppError('ASSET_ARCHIVED', 'The asset is archived.', { id });
    }
    if (sensor.kind !== 'counter') {
      throw new AppError('SENSOR_NOT_COUNTER', 'Only meters (counters) take readings by hand.', {
        id,
      });
    }
    if (sensor.last_value !== null && input.value < sensor.last_value) {
      throw new AppError('METER_DECREASED', "The reading is lower than the meter's latest.", {
        latest: sensor.last_value,
      });
    }
    const result = await ingestIn(
      trx,
      { db: trx, now: ctx.now, settings: DEFAULT_IOT_SETTINGS },
      { site_ids: [sensor.site_id] },
      [{ asset: sensor.asset_code, at: input.at, readings: { [sensor.sensor_key]: input.value } }],
    );
    const [refusal] = result.rejected;
    if (refusal) {
      throw new AppError('VALIDATION_FAILED', 'The request is invalid.', {
        issues: [{ path: 'at', message: refusal.message }],
      });
    }
    await audit(
      trx,
      { now: ctx.now, actor: userActor(ctx.user) },
      {
        action: 'sensor.reading',
        entity_type: 'sensor',
        entity_id: id,
        site_id: sensor.site_id,
        details: { sensor_key: sensor.sensor_key, value: input.value, at: at.toISOString() },
      },
    );
    return readSensor(trx, id);
  });
}
