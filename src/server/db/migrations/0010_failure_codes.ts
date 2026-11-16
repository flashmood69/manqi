// Failure codes of corrective work orders (PRD WO-08, DECISIONS B-04, B-52): problem, cause and
// remedy, each a lookup of its own category (the service checks the category). Preventive work
// uses the fixed code PM and stores none.

import { type Kysely, sql } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('work_orders')
    .addColumn('failure_problem_id', 'uuid', (c) => c.references('lookups.id'))
    .addColumn('failure_cause_id', 'uuid', (c) => c.references('lookups.id'))
    .addColumn('failure_remedy_id', 'uuid', (c) => c.references('lookups.id'))
    .execute();
  await db.schema
    .alterTable('work_orders')
    .addCheckConstraint(
      'work_orders_failure_codes_check',
      sql`kind = 'corrective'
        or (failure_problem_id is null and failure_cause_id is null and failure_remedy_id is null)`,
    )
    .execute();
}
