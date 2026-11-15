// Work requests and the work-order core (ARCHITECTURE §7, PRD WO-01–04, WO-06, WO-11;
// DECISIONS B-02, B-03, B-05, B-30, B-38): work_requests, work_orders, request_routes,
// wo_checklist_items and the append-only wo_events.
//
// Completion, verification, failure codes and parent_wo_id (M5), pm_schedule_id (M6) and
// required parts (M7) are added by the migrations of those milestones.

import { type Kysely, sql } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  // Human-readable numbers (§6.2): `RQ-000123` for requests, `WO-000123` for work orders.
  // Gaps after rolled-back transactions are acceptable.
  await sql`create sequence work_request_number_seq`.execute(db);
  await sql`create sequence work_order_number_seq`.execute(db);

  // A problem report, from the public portal (no account) or in-app. `new → converted` or
  // `new → rejected`, decided by a Manager or Admin of the site (B-02).
  await db.schema
    .createTable('work_requests')
    .addColumn('id', 'uuid', (c) => c.primaryKey())
    .addColumn('op_id', 'uuid')
    .addColumn('number', 'integer', (c) =>
      c.notNull().defaultTo(sql`nextval('work_request_number_seq')`),
    )
    .addColumn('site_id', 'uuid', (c) => c.notNull().references('sites.id'))
    .addColumn('asset_id', 'uuid')
    .addColumn('category_id', 'uuid', (c) => c.references('lookups.id'))
    .addColumn('description', 'text', (c) => c.notNull())
    .addColumn('source', 'text', (c) => c.notNull())
    .addColumn('requested_by', 'uuid', (c) => c.references('users.id'))
    .addColumn('reporter_name', 'text')
    .addColumn('reporter_contact', 'text')
    // SHA-256 (hex) of the unguessable status-link token; the token itself is shown once.
    .addColumn('status_token_hash', 'text')
    .addColumn('status', 'text', (c) => c.notNull().defaultTo('new'))
    .addColumn('decided_by', 'uuid', (c) => c.references('users.id'))
    .addColumn('decided_at', 'timestamptz')
    .addColumn('reject_reason', 'text')
    .addColumn('version', 'integer', (c) => c.notNull().defaultTo(1))
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addUniqueConstraint('work_requests_number_key', ['number'])
    .addUniqueConstraint('work_requests_op_id_key', ['op_id'])
    .addUniqueConstraint('work_requests_status_token_hash_key', ['status_token_hash'])
    // The asset, when given, belongs to the request's site.
    .addForeignKeyConstraint('work_requests_asset_fkey', ['asset_id', 'site_id'], 'assets', [
      'id',
      'site_id',
    ])
    .addCheckConstraint('work_requests_description_check', sql`description <> ''`)
    .addCheckConstraint(
      'work_requests_status_check',
      sql`status in ('new', 'converted', 'rejected')`,
    )
    // Portal reports have a reporter name and a status link but no account; in-app ones
    // have the submitting user and no status link.
    .addCheckConstraint(
      'work_requests_source_check',
      sql`(source = 'portal' and requested_by is null and coalesce(reporter_name, '') <> '' and status_token_hash is not null)
        or (source = 'app' and requested_by is not null and status_token_hash is null)`,
    )
    .addCheckConstraint(
      'work_requests_decision_check',
      sql`(status = 'new') = (decided_at is null) and (decided_at is null) = (decided_by is null)`,
    )
    .addCheckConstraint(
      'work_requests_reject_reason_check',
      sql`(status = 'rejected') = (reject_reason is not null) and reject_reason <> ''`,
    )
    .execute();
  await db.schema
    .createIndex('work_requests_site_status_idx')
    .on('work_requests')
    .columns(['site_id', 'status'])
    .execute();

  // Who reviews requests per site and work category (B-30). Routed users must be Managers of
  // the site or Admins; the service checks that (it depends on roles and user_sites).
  await db.schema
    .createTable('request_routes')
    .addColumn('site_id', 'uuid', (c) => c.notNull().references('sites.id'))
    .addColumn('category_id', 'uuid', (c) => c.notNull().references('lookups.id'))
    .addColumn('user_id', 'uuid', (c) => c.notNull().references('users.id'))
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addPrimaryKeyConstraint('request_routes_pkey', ['site_id', 'category_id', 'user_id'])
    .execute();
  await db.schema
    .createIndex('request_routes_user_idx')
    .on('request_routes')
    .column('user_id')
    .execute();

  // Planning fields per B-03; the state machine of B-02 lives in shared/domain/workorder.ts.
  await db.schema
    .createTable('work_orders')
    .addColumn('id', 'uuid', (c) => c.primaryKey())
    .addColumn('op_id', 'uuid')
    .addColumn('number', 'integer', (c) =>
      c.notNull().defaultTo(sql`nextval('work_order_number_seq')`),
    )
    .addColumn('site_id', 'uuid', (c) => c.notNull().references('sites.id'))
    .addColumn('asset_id', 'uuid')
    .addColumn('category_id', 'uuid', (c) => c.references('lookups.id'))
    // The request this WO was converted from (B-02 "links both").
    .addColumn('request_id', 'uuid', (c) => c.references('work_requests.id'))
    .addColumn('kind', 'text', (c) => c.notNull().defaultTo('corrective'))
    .addColumn('title', 'text', (c) => c.notNull())
    .addColumn('description', 'text', (c) => c.notNull().defaultTo(''))
    .addColumn('priority', 'text', (c) => c.notNull().defaultTo('medium'))
    .addColumn('status', 'text', (c) => c.notNull().defaultTo('open'))
    .addColumn('hold_reason', 'text')
    .addColumn('assignee_id', 'uuid', (c) => c.references('users.id'))
    .addColumn('planned_start_on', 'date')
    .addColumn('due_on', 'date')
    .addColumn('estimated_minutes', 'integer')
    // Null for system-generated work (PM job, M6).
    .addColumn('created_by', 'uuid', (c) => c.references('users.id'))
    .addColumn('version', 'integer', (c) => c.notNull().defaultTo(1))
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addUniqueConstraint('work_orders_number_key', ['number'])
    .addUniqueConstraint('work_orders_op_id_key', ['op_id'])
    .addUniqueConstraint('work_orders_request_id_key', ['request_id'])
    .addForeignKeyConstraint('work_orders_asset_fkey', ['asset_id', 'site_id'], 'assets', [
      'id',
      'site_id',
    ])
    .addCheckConstraint('work_orders_kind_check', sql`kind in ('corrective', 'preventive')`)
    .addCheckConstraint('work_orders_title_check', sql`title <> ''`)
    .addCheckConstraint(
      'work_orders_priority_check',
      sql`priority in ('critical', 'high', 'medium', 'low')`,
    )
    .addCheckConstraint(
      'work_orders_status_check',
      sql`status in ('open', 'in_progress', 'on_hold', 'completed', 'verified', 'cancelled')`,
    )
    // A hold always has its reason (parts / access / other), and only a hold has one.
    .addCheckConstraint(
      'work_orders_hold_reason_check',
      sql`(status = 'on_hold') = (hold_reason is not null)
        and (hold_reason is null or hold_reason in ('parts', 'access', 'other'))`,
    )
    .addCheckConstraint('work_orders_estimated_minutes_check', sql`estimated_minutes >= 0`)
    .execute();
  await db.schema
    .createIndex('work_orders_site_status_idx')
    .on('work_orders')
    .columns(['site_id', 'status'])
    .execute();
  await db.schema
    .createIndex('work_orders_assignee_idx')
    .on('work_orders')
    .column('assignee_id')
    .execute();
  await db.schema
    .createIndex('work_orders_site_planned_idx')
    .on('work_orders')
    .columns(['site_id', 'planned_start_on'])
    .execute();

  // Steps of one WO. Results (ok / not ok / n.a. / value) come with execution in M5.
  await db.schema
    .createTable('wo_checklist_items')
    .addColumn('id', 'uuid', (c) => c.primaryKey())
    .addColumn('op_id', 'uuid')
    .addColumn('wo_id', 'uuid', (c) => c.notNull().references('work_orders.id'))
    .addColumn('sort_order', 'integer', (c) => c.notNull())
    .addColumn('label', 'text', (c) => c.notNull())
    .addColumn('is_required', 'boolean', (c) => c.notNull().defaultTo(false))
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addUniqueConstraint('wo_checklist_items_op_id_key', ['op_id'])
    .addCheckConstraint('wo_checklist_items_label_check', sql`label <> ''`)
    .execute();
  await db.schema
    .createIndex('wo_checklist_items_wo_idx')
    .on('wo_checklist_items')
    .columns(['wo_id', 'sort_order'])
    .execute();

  // Append-only timeline of a WO: status changes (from, to, user, at, reason; B-02) and notes.
  // Labor, photo and part events are added by later migrations with a new type CHECK.
  // `op_id` makes retried transitions and notes (online or offline push) no-ops.
  await db.schema
    .createTable('wo_events')
    .addColumn('id', 'uuid', (c) => c.primaryKey())
    .addColumn('op_id', 'uuid')
    .addColumn('wo_id', 'uuid', (c) => c.notNull().references('work_orders.id'))
    .addColumn('user_id', 'uuid', (c) => c.notNull().references('users.id'))
    .addColumn('event_type', 'text', (c) => c.notNull())
    .addColumn('from_status', 'text')
    .addColumn('to_status', 'text')
    .addColumn('hold_reason', 'text')
    // The reason of a transition, or the text of a note.
    .addColumn('body', 'text')
    .addColumn('occurred_at', 'timestamptz', (c) => c.notNull())
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addUniqueConstraint('wo_events_op_id_key', ['op_id'])
    .addCheckConstraint(
      'wo_events_type_check',
      sql`event_type = 'status_change' and from_status is not null and to_status is not null
        or event_type = 'note' and from_status is null and to_status is null and coalesce(body, '') <> ''`,
    )
    .addCheckConstraint(
      'wo_events_status_check',
      sql`from_status in ('open', 'in_progress', 'on_hold', 'completed', 'verified', 'cancelled')
        and to_status in ('open', 'in_progress', 'on_hold', 'completed', 'verified', 'cancelled')`,
    )
    .addCheckConstraint(
      'wo_events_hold_reason_check',
      sql`(to_status is not distinct from 'on_hold') = (hold_reason is not null)
        and (hold_reason is null or hold_reason in ('parts', 'access', 'other'))`,
    )
    .execute();
  await db.schema
    .createIndex('wo_events_wo_idx')
    .on('wo_events')
    .columns(['wo_id', 'occurred_at', 'id'])
    .execute();
}
