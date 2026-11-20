// Pending rollups per sensor (ARCHITECTURE §11, §12, DECISIONS B-92). `rollup_from` is the
// earliest instant whose hourly and daily rollups are stale: ingestion lowers it to the
// earliest reading it stored, and the `telemetry.rollup` job recomputes the sensor's buckets
// from there and clears it. Late backlogs are therefore rolled up too, not only the current
// hour. The partial index lists the pending sensors.

import { type Kysely, sql } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('sensors').addColumn('rollup_from', 'timestamptz').execute();
  await sql`create index sensors_rollup_idx on sensors (rollup_from) where rollup_from is not null`.execute(
    db,
  );
}
