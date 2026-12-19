// The `backup_failed` notification (DECISIONS B-100 point 6): a failed or skipped backup run
// notifies every active Admin. The notification opens the admin page; its entity is the run
// (`entity_type` `backup`, `entity_id` the run's id), so each failed run is one notification.

import { type Kysely, sql } from 'kysely';

const KINDS = sql`kind in ('wo_assigned', 'wo_critical', 'alert_fired', 'request_submitted',
  'request_recategorized', 'low_stock', 'sync_rejected', 'backup_failed')`;

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('notifications').dropConstraint('notifications_kind_check').execute();
  await db.schema
    .alterTable('notifications')
    .addCheckConstraint('notifications_kind_check', KINDS)
    .execute();

  await db.schema
    .alterTable('notifications')
    .dropConstraint('notifications_entity_type_check')
    .execute();
  await db.schema
    .alterTable('notifications')
    .addCheckConstraint(
      'notifications_entity_type_check',
      sql`entity_type in ('work_order', 'work_request', 'part', 'alert', 'backup')`,
    )
    .execute();

  await db.schema.alterTable('push_mutes').dropConstraint('push_mutes_kind_check').execute();
  await db.schema
    .alterTable('push_mutes')
    .addCheckConstraint('push_mutes_kind_check', KINDS)
    .execute();
}
