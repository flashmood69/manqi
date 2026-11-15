// Public request portal settings per site (DECISIONS B-05, B-27, B-28, B-45): whether the site
// takes reports without an account, whether it also takes them without a scanned label, and the
// optional site PIN for those (scrypt hash, like passwords; never stored or returned in clear).

import { type Kysely, sql } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('sites')
    .addColumn('is_portal_enabled', 'boolean', (c) => c.notNull().defaultTo(false))
    .addColumn('is_portal_without_qr', 'boolean', (c) => c.notNull().defaultTo(false))
    .addColumn('portal_pin_hash', 'text')
    .execute();
  await db.schema
    .alterTable('sites')
    .addCheckConstraint('sites_portal_pin_hash_check', sql`portal_pin_hash <> ''`)
    .execute();
}
