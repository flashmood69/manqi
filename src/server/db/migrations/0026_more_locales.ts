// German, Spanish, French and Brazilian Portuguese as UI languages (PRD NFR-17, DECISIONS B-114
// point 11).

import { type Kysely, sql } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('users').dropConstraint('users_locale_check').execute();
  await db.schema
    .alterTable('users')
    .addCheckConstraint('users_locale_check', sql`locale in ('de', 'en', 'es', 'fr', 'it', 'pt')`)
    .execute();
}
