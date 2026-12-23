// The UI language a user chose (PRD NFR-17, DECISIONS B-114 point 3). Null: the user did not
// choose one, so the browser's language applies, or English.

import { type Kysely, sql } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('users').addColumn('locale', 'text').execute();
  await db.schema
    .alterTable('users')
    .addCheckConstraint('users_locale_check', sql`locale in ('en', 'it')`)
    .execute();
}
