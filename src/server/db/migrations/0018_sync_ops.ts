// Offline sync (ARCHITECTURE §10, DECISIONS A-13, B-06, B-81): one row per offline command the
// server has processed, so a pushed op is answered once and for all. `applied` ops answer
// `duplicate` when pushed again; `rejected` ops keep their error and are answered `rejected`
// again without being re-run (the technician copies or discards them on the device).
// Server bookkeeping, not a business record: the business change itself lives in its own table
// (wo_events, stock_movements, work_requests) with its audit event.

import { type Kysely, sql } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('sync_ops')
    // The client's op id; the same id is the `op_id` of the record the command wrote.
    .addColumn('op_id', 'uuid', (c) => c.primaryKey())
    .addColumn('user_id', 'uuid', (c) => c.notNull().references('users.id'))
    .addColumn('op_type', 'text', (c) => c.notNull())
    // The work order the command is about; null for `create_request`. No foreign key: a
    // rejected op may name a work order that does not exist.
    .addColumn('wo_id', 'uuid')
    .addColumn('result', 'text', (c) => c.notNull())
    // `{ code, message, details }` of a rejection; null when applied.
    .addColumn('error', 'jsonb')
    // When the device recorded the command, and when the server processed it.
    .addColumn('client_created_at', 'timestamptz', (c) => c.notNull())
    .addColumn('processed_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addCheckConstraint(
      'sync_ops_op_type_check',
      sql`op_type in ('start', 'hold', 'resume', 'add_note', 'log_labor', 'set_checklist_result',
        'consume_part', 'attach_photo', 'complete', 'create_request')`,
    )
    .addCheckConstraint('sync_ops_result_check', sql`result in ('applied', 'rejected')`)
    .addCheckConstraint(
      'sync_ops_error_check',
      sql`(result = 'rejected') = (error is not null and jsonb_typeof(error) = 'object')`,
    )
    .addCheckConstraint('sync_ops_wo_check', sql`(op_type = 'create_request') = (wo_id is null)`)
    .execute();
  await sql`create index sync_ops_user_idx on sync_ops (user_id, processed_at)`.execute(db);
}
