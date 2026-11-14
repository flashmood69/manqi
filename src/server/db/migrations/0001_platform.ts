// Platform tables: settings, job_state, audit_events, files (ARCHITECTURE §7).
// Foreign keys to users, sites and api_keys are added by the M2 migration that creates them.

import { type Kysely, sql } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  // Admin-editable configuration; everything that is not an environment variable (§14).
  await db.schema
    .createTable('settings')
    .addColumn('setting_key', 'text', (c) => c.primaryKey())
    .addColumn('setting_value', 'jsonb', (c) => c.notNull())
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .execute();

  // Last run of each scheduler job (§12).
  await db.schema
    .createTable('job_state')
    .addColumn('job_name', 'text', (c) => c.primaryKey())
    .addColumn('last_started_at', 'timestamptz')
    .addColumn('last_finished_at', 'timestamptz')
    .addColumn('last_status', 'text')
    .addColumn('last_error', 'text')
    .addCheckConstraint(
      'job_state_last_status_check',
      sql`last_status in ('running', 'succeeded', 'failed')`,
    )
    .execute();

  // Who did what to which record, written in the same transaction as the change
  // (PRD WO-10, IAM-06, NFR-05). `entity_id` is text because some entities have text keys
  // (settings); `site_id` is null for records that belong to no site.
  await db.schema
    .createTable('audit_events')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`uuidv7()`))
    .addColumn('occurred_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('actor_type', 'text', (c) => c.notNull())
    .addColumn('actor_id', 'uuid')
    .addColumn('action', 'text', (c) => c.notNull())
    .addColumn('entity_type', 'text', (c) => c.notNull())
    .addColumn('entity_id', 'text')
    .addColumn('site_id', 'uuid')
    .addColumn('details', 'jsonb', (c) => c.notNull().defaultTo(sql`'{}'::jsonb`))
    .addCheckConstraint(
      'audit_events_actor_type_check',
      sql`actor_type in ('user', 'api_key', 'system')`,
    )
    .addCheckConstraint(
      'audit_events_actor_check',
      sql`(actor_type = 'system') = (actor_id is null)`,
    )
    .addCheckConstraint('audit_events_action_check', sql`action <> ''`)
    .execute();
  await db.schema
    .createIndex('audit_events_occurred_idx')
    .on('audit_events')
    .columns(['occurred_at', 'id'])
    .execute();
  await db.schema
    .createIndex('audit_events_entity_idx')
    .on('audit_events')
    .columns(['entity_type', 'entity_id', 'occurred_at'])
    .execute();
  await db.schema
    .createIndex('audit_events_actor_idx')
    .on('audit_events')
    .columns(['actor_id', 'occurred_at'])
    .execute();

  // Uploaded files (§9). The id is created by the client, because offline photos are
  // uploaded before they are attached; owner_type/owner_id stay null until then.
  await db.schema
    .createTable('files')
    .addColumn('id', 'uuid', (c) => c.primaryKey())
    .addColumn('storage_path', 'text', (c) => c.notNull())
    .addColumn('mime_type', 'text', (c) => c.notNull())
    .addColumn('size_bytes', 'integer', (c) => c.notNull())
    .addColumn('sha256', 'text', (c) => c.notNull())
    .addColumn('owner_type', 'text')
    .addColumn('owner_id', 'uuid')
    .addColumn('site_id', 'uuid')
    .addColumn('uploaded_by', 'uuid')
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('archived_at', 'timestamptz')
    .addUniqueConstraint('files_storage_path_key', ['storage_path'])
    .addCheckConstraint(
      'files_mime_type_check',
      sql`mime_type in ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')`,
    )
    .addCheckConstraint('files_size_bytes_check', sql`size_bytes between 1 and 10485760`)
    .addCheckConstraint('files_sha256_check', sql`sha256 ~ '^[0-9a-f]{64}$'`)
    .addCheckConstraint('files_owner_check', sql`(owner_type is null) = (owner_id is null)`)
    .execute();
  await db.schema
    .createIndex('files_owner_idx')
    .on('files')
    .columns(['owner_type', 'owner_id'])
    .execute();
}
