// `inventory.low_stock` (ARCHITECTURE §12, PRD INV-04, DECISIONS B-11, B-63, B-64): every 15
// minutes, finds the low-stock crossings it has not handled yet and marks them handled.
//
// A crossing is a `low_since` value (kept by every movement and reorder-point change, B-63).
// One statement marks every new crossing (`notified_low_since := low_since`) and returns it, so
// each crossing is handled exactly once, also after a crash or with overlapping runs. Stock that
// recovers and becomes low again starts a new crossing. Archived parts and sites are skipped;
// they are handled if they become active again while still low.
//
// The notification itself (site managers, B-11) needs the `notifications` table of M8, which
// inserts them in this transaction for the returned rows.

import { sql } from 'kysely';
import type { Job, JobContext } from './scheduler.ts';

export async function runLowStock({ db, log }: JobContext): Promise<void> {
  const crossings = await db.transaction().execute(async (trx) =>
    trx
      .updateTable('part_stock as s')
      .set((eb) => ({ notified_low_since: eb.ref('s.low_since') }))
      .where('s.low_since', 'is not', null)
      .where(sql<boolean>`s.notified_low_since is distinct from s.low_since`)
      .where(({ exists, selectFrom }) =>
        exists(
          selectFrom('parts as p')
            .select('p.id')
            .whereRef('p.id', '=', 's.part_id')
            .where('p.archived_at', 'is', null),
        ),
      )
      .where(({ exists, selectFrom }) =>
        exists(
          selectFrom('sites as st')
            .select('st.id')
            .whereRef('st.id', '=', 's.site_id')
            .where('st.archived_at', 'is', null),
        ),
      )
      .returning(['s.id', 's.part_id', 's.site_id', 's.low_since'])
      .execute(),
  );
  if (crossings.length > 0) {
    log.info({ crossings: crossings.length }, 'New low-stock crossings handled');
  }
}

export const lowStockJob: Job = {
  name: 'inventory.low_stock',
  intervalMs: 15 * 60_000,
  run: runLowStock,
};
