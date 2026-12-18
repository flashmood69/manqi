// Meter-based PM (ARCHITECTURE §7, §11, §12; PRD PM-01; DECISIONS B-55, B-99): a PM schedule
// is either calendar (the columns of 0013) or meter, driven by a counter sensor of its asset.
//
// A meter schedule is due when the sensor's latest value reaches `next_due_value`; the
// `pm.generate` job advances it by `meter_interval` (fixed) or from the meter reading when the
// previous work was closed (floating). The calendar columns are null for meter schedules and
// the meter columns null for calendar ones. Existing schedules are calendar and stay unchanged.

import { type Kysely, sql } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  // Target of the "sensor of the schedule's asset" key below. A sensor's asset never changes
  // (B-89), and the asset fixes the site.
  await db.schema
    .alterTable('sensors')
    .addUniqueConstraint('sensors_id_asset_key', ['id', 'asset_id'])
    .execute();

  await db.schema
    .alterTable('pm_schedules')
    .addColumn('sensor_id', 'uuid')
    // In the sensor's unit, e.g. 500 (operating hours).
    .addColumn('meter_interval', sql`numeric(14, 3)`)
    // The reading at which the next work is due (fixed); the one last generated (floating).
    .addColumn('next_due_value', sql`numeric(14, 3)`)
    .execute();
  for (const column of ['interval_count', 'interval_unit', 'anchor_on', 'next_due_on']) {
    await db.schema
      .alterTable('pm_schedules')
      .alterColumn(column, (c) => c.dropNotNull())
      .execute();
  }
  await db.schema
    .alterTable('pm_schedules')
    .dropConstraint('pm_schedules_trigger_type_check')
    .execute();

  await db.schema
    .alterTable('pm_schedules')
    .addForeignKeyConstraint('pm_schedules_sensor_fkey', ['sensor_id', 'asset_id'], 'sensors', [
      'id',
      'asset_id',
    ])
    .execute();
  await db.schema
    .alterTable('pm_schedules')
    .addCheckConstraint(
      'pm_schedules_trigger_type_check',
      sql`trigger_type in ('calendar', 'meter')`,
    )
    .execute();
  // Each trigger has exactly its own columns. Meter PM has no lead time in release 1 (B-99).
  await db.schema
    .alterTable('pm_schedules')
    .addCheckConstraint(
      'pm_schedules_trigger_columns_check',
      sql`(trigger_type = 'calendar'
            and interval_count is not null and interval_unit is not null
            and anchor_on is not null and next_due_on is not null
            and sensor_id is null and meter_interval is null and next_due_value is null)
          or (trigger_type = 'meter'
            and sensor_id is not null and meter_interval is not null
            and next_due_value is not null and lead_days = 0
            and interval_count is null and interval_unit is null
            and anchor_on is null and next_due_on is null)`,
    )
    .execute();
  await db.schema
    .alterTable('pm_schedules')
    .addCheckConstraint('pm_schedules_meter_interval_check', sql`meter_interval > 0`)
    .execute();
  // The pm.generate job reads active meter schedules by sensor.
  await db.schema
    .createIndex('pm_schedules_sensor_idx')
    .on('pm_schedules')
    .column('sensor_id')
    .where(sql.ref('sensor_id'), 'is not', null)
    .execute();
}
