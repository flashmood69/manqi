// Follow-up work orders (DECISIONS B-02, B-53): further work on a closed work order is a new
// work order pointing to it with `parent_wo_id`, in the same site.

import type { Kysely } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  // Target of the same-site key below.
  await db.schema
    .alterTable('work_orders')
    .addUniqueConstraint('work_orders_id_site_key', ['id', 'site_id'])
    .execute();
  await db.schema.alterTable('work_orders').addColumn('parent_wo_id', 'uuid').execute();
  await db.schema
    .alterTable('work_orders')
    .addForeignKeyConstraint(
      'work_orders_parent_fkey',
      ['parent_wo_id', 'site_id'],
      'work_orders',
      ['id', 'site_id'],
    )
    .execute();
  await db.schema
    .createIndex('work_orders_parent_idx')
    .on('work_orders')
    .column('parent_wo_id')
    .execute();
}
