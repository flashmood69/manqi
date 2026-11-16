// The work orders of one asset, for its maintenance history (PRD AST-05, DECISIONS B-54).
// The composite foreign key (asset_id, site_id) does not index asset_id by itself.

import type { Kysely } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createIndex('work_orders_asset_idx')
    .on('work_orders')
    .column('asset_id')
    .execute();
}
