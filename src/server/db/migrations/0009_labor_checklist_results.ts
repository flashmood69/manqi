// Labor entries and checklist results on the work-order timeline (PRD WO-04, WO-09,
// DECISIONS B-04, B-50). Both are append-only `wo_events`: a step's current result is its
// latest `checklist_result` event.

import { type Kysely, sql } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  // Target of the same-WO key below: a result belongs to a step of its own work order.
  await db.schema
    .alterTable('wo_checklist_items')
    .addUniqueConstraint('wo_checklist_items_id_wo_key', ['id', 'wo_id'])
    .execute();

  await db.schema
    .alterTable('wo_events')
    .addColumn('minutes', 'integer')
    .addColumn('labor_category_id', 'uuid', (c) => c.references('lookups.id'))
    .addColumn('checklist_item_id', 'uuid')
    .addColumn('result', 'text')
    .addColumn('value', 'double precision')
    .execute();
  await db.schema
    .alterTable('wo_events')
    .addForeignKeyConstraint(
      'wo_events_checklist_item_fkey',
      ['checklist_item_id', 'wo_id'],
      'wo_checklist_items',
      ['id', 'wo_id'],
    )
    .execute();

  // Each event type has exactly its own columns.
  await db.schema.alterTable('wo_events').dropConstraint('wo_events_type_check').execute();
  await db.schema
    .alterTable('wo_events')
    .addCheckConstraint(
      'wo_events_type_check',
      sql`event_type in ('status_change', 'note', 'photo', 'labor', 'checklist_result')
        and (from_status is not null and to_status is not null) = (event_type = 'status_change')
        and (from_status is null) = (to_status is null)
        and (event_type <> 'note' or coalesce(body, '') <> '')
        and (body is null or event_type in ('status_change', 'note'))
        and (file_id is not null) = (event_type = 'photo')
        and (minutes is not null) = (event_type = 'labor')
        and (labor_category_id is null or event_type = 'labor')
        and (checklist_item_id is not null) = (event_type = 'checklist_result')
        and (result is not null) = (event_type = 'checklist_result')`,
    )
    .execute();
  await db.schema
    .alterTable('wo_events')
    .addCheckConstraint('wo_events_minutes_check', sql`minutes between 1 and 1440`)
    .execute();
  await db.schema
    .alterTable('wo_events')
    .addCheckConstraint(
      'wo_events_result_check',
      sql`(result is null or result in ('ok', 'not_ok', 'n_a', 'value'))
        and (value is not null) = (result is not distinct from 'value')
        and (value is null or value not in ('NaN', 'Infinity', '-Infinity'))`,
    )
    .execute();
  await db.schema
    .createIndex('wo_events_checklist_item_idx')
    .on('wo_events')
    .columns(['checklist_item_id', 'occurred_at', 'id'])
    .where(sql.ref('checklist_item_id'), 'is not', null)
    .execute();
}
