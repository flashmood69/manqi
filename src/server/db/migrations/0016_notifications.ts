// In-app notifications (ARCHITECTURE §7, §13, DECISIONS B-11, B-67): one row per recipient.
// The row keeps the kind, the record it opens and the values of its message; the text is
// rendered in the browser, so it stays translatable. Personal UI state, not a business record:
// `read_at` is the only change, and rows are kept (no retention in release 1).

import { type Kysely, sql } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('notifications')
    .addColumn('id', 'uuid', (c) => c.primaryKey())
    .addColumn('user_id', 'uuid', (c) => c.notNull().references('users.id'))
    // The site of the record; lists hide notifications of sites the user no longer has.
    .addColumn('site_id', 'uuid', (c) => c.references('sites.id'))
    .addColumn('kind', 'text', (c) => c.notNull())
    // The record the notification opens. Several tables, so no foreign key.
    .addColumn('entity_type', 'text', (c) => c.notNull())
    .addColumn('entity_id', 'uuid', (c) => c.notNull())
    .addColumn('params', 'jsonb', (c) => c.notNull().defaultTo(sql`'{}'::jsonb`))
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('read_at', 'timestamptz')
    .addCheckConstraint(
      'notifications_kind_check',
      sql`kind in ('wo_assigned', 'wo_critical', 'alert_fired', 'request_submitted',
        'request_recategorized', 'low_stock', 'sync_rejected')`,
    )
    .addCheckConstraint(
      'notifications_entity_type_check',
      sql`entity_type in ('work_order', 'work_request', 'part', 'alert')`,
    )
    .addCheckConstraint('notifications_params_check', sql`jsonb_typeof(params) = 'object'`)
    .execute();
  // The user's list, newest first, and the unread count of the bell.
  await sql`create index notifications_user_idx on notifications (user_id, created_at desc, id desc)`.execute(
    db,
  );
  await sql`create index notifications_unread_idx on notifications (user_id) where read_at is null`.execute(
    db,
  );
}
