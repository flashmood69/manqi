// Idempotent API key creation (ARCHITECTURE §8): like 0003 for sites, lookups and users.

import type { Kysely } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('api_keys').addColumn('op_id', 'uuid').execute();
  await db.schema
    .alterTable('api_keys')
    .addUniqueConstraint('api_keys_op_id_key', ['op_id'])
    .execute();
}
