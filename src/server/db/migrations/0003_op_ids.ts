// Idempotent creates (ARCHITECTURE §6.2, §8): a nullable, unique `op_id` on the records that
// admin screens create, so a retried POST finds the row it already made instead of a duplicate.

import type { Kysely } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  for (const table of ['sites', 'lookups', 'users']) {
    await db.schema.alterTable(table).addColumn('op_id', 'uuid').execute();
    await db.schema
      .alterTable(table)
      .addUniqueConstraint(`${table}_op_id_key`, ['op_id'])
      .execute();
  }
}
