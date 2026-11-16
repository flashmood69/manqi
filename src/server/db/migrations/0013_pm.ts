// Preventive maintenance records (ARCHITECTURE §7, PRD PM-01–03, DECISIONS B-55):
// pm_templates (global, reusable task content), pm_schedules (calendar recurrence per asset)
// and the link from generated work orders to their schedule, template and due occurrence.
//
// Meter triggers and their columns come with M13; the next-due rules live in
// shared/domain/pm.ts.

import { type Kysely, sql } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  // Global, like asset types and lookups (A-24). `checklist` is a JSON array of
  // `{ label, is_required }` steps, validated by the shared zod schema and copied into
  // wo_checklist_items when work is generated.
  await db.schema
    .createTable('pm_templates')
    .addColumn('id', 'uuid', (c) => c.primaryKey())
    .addColumn('op_id', 'uuid')
    .addColumn('name', 'text', (c) => c.notNull())
    .addColumn('description', 'text', (c) => c.notNull().defaultTo(''))
    .addColumn('checklist', 'jsonb', (c) => c.notNull().defaultTo(sql`'[]'::jsonb`))
    .addColumn('estimated_minutes', 'integer')
    .addColumn('version', 'integer', (c) => c.notNull().defaultTo(1))
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('archived_at', 'timestamptz')
    .addUniqueConstraint('pm_templates_name_key', ['name'])
    .addUniqueConstraint('pm_templates_op_id_key', ['op_id'])
    .addCheckConstraint('pm_templates_name_check', sql`name <> ''`)
    .addCheckConstraint('pm_templates_checklist_check', sql`jsonb_typeof(checklist) = 'array'`)
    .addCheckConstraint('pm_templates_estimated_minutes_check', sql`estimated_minutes >= 0`)
    .execute();

  // One recurring PM of one asset. `fixed`: occurrences are anchor + n × interval;
  // `floating`: the next occurrence counts from the completion of the previous one.
  // Work is generated `lead_days` before `next_due_on`.
  await db.schema
    .createTable('pm_schedules')
    .addColumn('id', 'uuid', (c) => c.primaryKey())
    .addColumn('op_id', 'uuid')
    .addColumn('site_id', 'uuid', (c) => c.notNull().references('sites.id'))
    .addColumn('asset_id', 'uuid', (c) => c.notNull())
    .addColumn('template_id', 'uuid', (c) => c.notNull().references('pm_templates.id'))
    .addColumn('trigger_type', 'text', (c) => c.notNull().defaultTo('calendar'))
    .addColumn('recurrence', 'text', (c) => c.notNull())
    .addColumn('interval_count', 'integer', (c) => c.notNull())
    .addColumn('interval_unit', 'text', (c) => c.notNull())
    .addColumn('anchor_on', 'date', (c) => c.notNull())
    .addColumn('next_due_on', 'date', (c) => c.notNull())
    .addColumn('lead_days', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('priority', 'text', (c) => c.notNull().defaultTo('medium'))
    .addColumn('assignee_id', 'uuid', (c) => c.references('users.id'))
    .addColumn('version', 'integer', (c) => c.notNull().defaultTo(1))
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('archived_at', 'timestamptz')
    .addUniqueConstraint('pm_schedules_op_id_key', ['op_id'])
    // Target of the same-site key from work_orders below.
    .addUniqueConstraint('pm_schedules_id_site_key', ['id', 'site_id'])
    .addForeignKeyConstraint('pm_schedules_asset_fkey', ['asset_id', 'site_id'], 'assets', [
      'id',
      'site_id',
    ])
    .addCheckConstraint('pm_schedules_trigger_type_check', sql`trigger_type in ('calendar')`)
    .addCheckConstraint('pm_schedules_recurrence_check', sql`recurrence in ('fixed', 'floating')`)
    .addCheckConstraint('pm_schedules_interval_count_check', sql`interval_count > 0`)
    .addCheckConstraint(
      'pm_schedules_interval_unit_check',
      sql`interval_unit in ('days', 'weeks', 'months')`,
    )
    .addCheckConstraint('pm_schedules_lead_days_check', sql`lead_days >= 0`)
    .addCheckConstraint(
      'pm_schedules_priority_check',
      sql`priority in ('critical', 'high', 'medium', 'low')`,
    )
    .execute();
  await db.schema
    .createIndex('pm_schedules_site_idx')
    .on('pm_schedules')
    .column('site_id')
    .execute();
  await db.schema
    .createIndex('pm_schedules_asset_idx')
    .on('pm_schedules')
    .column('asset_id')
    .execute();
  // The pm.generate job reads active schedules by due date.
  await db.schema
    .createIndex('pm_schedules_due_idx')
    .on('pm_schedules')
    .column('next_due_on')
    .where(sql.ref('archived_at'), 'is', null)
    .execute();

  // Generated work: its schedule (same site), the template it was made from, and the
  // occurrence it covers (`due_key`, the due date `YYYY-MM-DD` for calendar PM). The unique
  // key makes generation idempotent (ARCHITECTURE §12).
  await db.schema
    .alterTable('work_orders')
    .addColumn('pm_schedule_id', 'uuid')
    .addColumn('pm_template_id', 'uuid', (c) => c.references('pm_templates.id'))
    .addColumn('due_key', 'text')
    .execute();
  await db.schema
    .alterTable('work_orders')
    .addForeignKeyConstraint(
      'work_orders_pm_schedule_fkey',
      ['pm_schedule_id', 'site_id'],
      'pm_schedules',
      ['id', 'site_id'],
    )
    .execute();
  await db.schema
    .alterTable('work_orders')
    .addUniqueConstraint('work_orders_pm_due_key', ['pm_schedule_id', 'due_key'])
    .execute();
  // All three PM columns together, on preventive work only. Manual preventive work has none.
  await db.schema
    .alterTable('work_orders')
    .addCheckConstraint(
      'work_orders_pm_check',
      sql`(pm_schedule_id is null) = (due_key is null)
        and (pm_schedule_id is null) = (pm_template_id is null)
        and (pm_schedule_id is null or kind = 'preventive')
        and due_key <> ''`,
    )
    .execute();
}
