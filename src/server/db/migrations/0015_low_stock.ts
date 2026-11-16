// Low-stock notices once per crossing (PRD INV-04, ARCHITECTURE §12, DECISIONS B-64).
// `low_since` marks the current crossing (kept by movements and reorder-point changes, B-63);
// `notified_low_since` is the `low_since` the `inventory.low_stock` job last handled, so a
// crossing is new exactly when the two differ. The partial index serves the job and the
// low-stock list, which read only low rows.

import { type Kysely, sql } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('part_stock').addColumn('notified_low_since', 'timestamptz').execute();
  await sql`create index part_stock_low_idx on part_stock (site_id) where low_since is not null`.execute(
    db,
  );
}
