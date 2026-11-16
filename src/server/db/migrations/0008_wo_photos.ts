// Photos on work orders (PRD WO-04, WO-05, DECISIONS B-49): a `photo` entry of the append-only
// timeline points to its file (`files`, B-47). A file is attached at most once.

import { type Kysely, sql } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('wo_events')
    .addColumn('file_id', 'uuid', (c) => c.references('files.id'))
    .execute();
  await db.schema
    .alterTable('wo_events')
    .addUniqueConstraint('wo_events_file_id_key', ['file_id'])
    .execute();
  await db.schema.alterTable('wo_events').dropConstraint('wo_events_type_check').execute();
  await db.schema
    .alterTable('wo_events')
    .addCheckConstraint(
      'wo_events_type_check',
      sql`event_type = 'status_change' and from_status is not null and to_status is not null and file_id is null
        or event_type = 'note' and from_status is null and to_status is null and coalesce(body, '') <> '' and file_id is null
        or event_type = 'photo' and from_status is null and to_status is null and body is null and file_id is not null`,
    )
    .execute();
}
