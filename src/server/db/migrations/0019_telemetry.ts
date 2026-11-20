// Telemetry (ARCHITECTURE §7, §11, PRD IOT-01–03, IOT-06–07, DECISIONS B-07, B-87, B-88): the
// sensors configured on assets, their raw readings and the hourly and daily rollups.
//
// Readings are measurements, not business records: they are not audited (B-66), and raw rows
// older than `iot.raw_retention_days` are deleted by the `telemetry.retention` job. Rollups are
// kept forever. Sensors are business records: archived, never deleted.

import { type Kysely, sql } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  // A sensor belongs to one asset, in the asset's site (fixed at creation, B-33), so `site_id`
  // can be filtered on directly; the composite foreign key keeps it equal to the asset's.
  await db.schema
    .createTable('sensors')
    .addColumn('id', 'uuid', (c) => c.primaryKey())
    .addColumn('op_id', 'uuid')
    .addColumn('site_id', 'uuid', (c) => c.notNull())
    .addColumn('asset_id', 'uuid', (c) => c.notNull())
    // Lower-case, safe as an MQTT topic level (contracts/iot.md §1.1).
    .addColumn('sensor_key', 'text', (c) => c.notNull())
    // Free text such as `bar`, `°C`, `mm/s` (B-88); payloads carry values only (B-07).
    .addColumn('unit', 'text', (c) => c.notNull())
    .addColumn('kind', 'text', (c) => c.notNull())
    // The newest in-order reading (contracts/iot.md §1.4), for lists and the sensor panel.
    .addColumn('last_value', 'double precision')
    .addColumn('last_at', 'timestamptz')
    .addColumn('version', 'integer', (c) => c.notNull().defaultTo(1))
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('archived_at', 'timestamptz')
    .addForeignKeyConstraint('sensors_asset_fkey', ['asset_id', 'site_id'], 'assets', [
      'id',
      'site_id',
    ])
    // Archived sensors included: a key names one sensor of the asset for good, so its readings
    // keep their meaning; an archived sensor is restored rather than created again (B-88).
    .addUniqueConstraint('sensors_asset_key_key', ['asset_id', 'sensor_key'])
    .addUniqueConstraint('sensors_op_id_key', ['op_id'])
    .addCheckConstraint('sensors_key_check', sql`sensor_key ~ '^[a-z0-9][a-z0-9_-]{0,31}$'`)
    .addCheckConstraint(
      'sensors_unit_check',
      sql`char_length(unit) between 1 and 16 and unit = btrim(unit)`,
    )
    .addCheckConstraint('sensors_kind_check', sql`kind in ('gauge', 'counter')`)
    .addCheckConstraint(
      'sensors_last_check',
      sql`(last_at is null) = (last_value is null) and (last_value is null or ${finite('last_value')})`,
    )
    .execute();
  await db.schema
    .createIndex('sensors_site_idx')
    .on('sensors')
    .columns(['site_id', 'asset_id'])
    .execute();

  // Raw readings: one value per sensor and instant (duplicates are ignored with
  // `ON CONFLICT DO NOTHING`, contracts/iot.md §1.4). No id and no other columns: this is the
  // largest table, so every byte per row counts.
  await db.schema
    .createTable('readings')
    .addColumn('sensor_id', 'uuid', (c) => c.notNull().references('sensors.id'))
    .addColumn('at', 'timestamptz', (c) => c.notNull())
    .addColumn('value', 'double precision', (c) => c.notNull())
    .addPrimaryKeyConstraint('readings_pkey', ['sensor_id', 'at'])
    .addCheckConstraint('readings_value_check', finite('value'))
    .execute();
  // Rollups read recent hours across all sensors and retention deletes old rows across all
  // sensors. Readings arrive roughly in time order, so a BRIN index (built in, a few pages,
  // nearly free on insert) narrows both scans without a second B-tree on the biggest table.
  await sql`create index readings_at_brin on readings using brin (at)`.execute(db);

  // Hourly and daily aggregates per sensor (IOT-07), recomputed by `telemetry.rollup` with
  // `INSERT … ON CONFLICT DO UPDATE`. `bucket_at` is the instant the bucket starts.
  await db.schema
    .createTable('reading_rollups')
    .addColumn('sensor_id', 'uuid', (c) => c.notNull().references('sensors.id'))
    .addColumn('period', 'text', (c) => c.notNull())
    .addColumn('bucket_at', 'timestamptz', (c) => c.notNull())
    .addColumn('min', 'double precision', (c) => c.notNull())
    .addColumn('max', 'double precision', (c) => c.notNull())
    .addColumn('sum', 'double precision', (c) => c.notNull())
    .addColumn('count', 'integer', (c) => c.notNull())
    .addPrimaryKeyConstraint('reading_rollups_pkey', ['sensor_id', 'period', 'bucket_at'])
    .addCheckConstraint('reading_rollups_period_check', sql`period in ('hour', 'day')`)
    .addCheckConstraint(
      'reading_rollups_values_check',
      sql`count > 0 and min <= max and ${finite('min')} and ${finite('max')} and ${finite('sum')}`,
    )
    .execute();
}

/** `double precision` accepts NaN and ±Infinity; readings must be finite (contracts/iot.md §1.2). */
function finite(column: string) {
  return sql`${sql.ref(column)} not in ('NaN'::float8, 'Infinity'::float8, '-Infinity'::float8)`;
}
