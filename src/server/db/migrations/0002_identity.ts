// Organization & access and configuration tables (ARCHITECTURE §7, §9): sites, users,
// user_sites, sessions, api_keys, api_key_sites (DECISIONS A-23), lookups (A-24).
// Also adds the foreign keys from the 0001 platform tables to sites and users.

import { type Kysely, sql } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  // Root scope of all site-owned records. Archived, never deleted.
  await db.schema
    .createTable('sites')
    .addColumn('id', 'uuid', (c) => c.primaryKey())
    .addColumn('code', 'text', (c) => c.notNull())
    .addColumn('name', 'text', (c) => c.notNull())
    .addColumn('time_zone', 'text', (c) => c.notNull())
    .addColumn('version', 'integer', (c) => c.notNull().defaultTo(1))
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('archived_at', 'timestamptz')
    .addUniqueConstraint('sites_code_key', ['code'])
    .addCheckConstraint('sites_code_check', sql`code <> '' and code = upper(code)`)
    .addCheckConstraint('sites_name_check', sql`name <> ''`)
    // The zone name itself is validated with Intl in the shared zod schema.
    .addCheckConstraint('sites_time_zone_check', sql`time_zone <> ''`)
    .execute();

  // Individual accounts (IAM-03). Disabled, never deleted.
  await db.schema
    .createTable('users')
    .addColumn('id', 'uuid', (c) => c.primaryKey())
    .addColumn('email', 'text', (c) => c.notNull())
    .addColumn('name', 'text', (c) => c.notNull())
    .addColumn('role', 'text', (c) => c.notNull())
    .addColumn('password_hash', 'text', (c) => c.notNull())
    .addColumn('is_password_temporary', 'boolean', (c) => c.notNull().defaultTo(false))
    .addColumn('disabled_at', 'timestamptz')
    .addColumn('version', 'integer', (c) => c.notNull().defaultTo(1))
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addUniqueConstraint('users_email_key', ['email'])
    .addCheckConstraint('users_email_check', sql`email <> '' and email = lower(email)`)
    .addCheckConstraint('users_name_check', sql`name <> ''`)
    .addCheckConstraint(
      'users_role_check',
      sql`role in ('admin', 'manager', 'technician', 'requester')`,
    )
    .addCheckConstraint('users_password_hash_check', sql`password_hash <> ''`)
    .execute();

  // Sites of site-scoped users (IAM-02). Admins are global and need no rows (B-19).
  await db.schema
    .createTable('user_sites')
    .addColumn('user_id', 'uuid', (c) => c.notNull())
    .addColumn('site_id', 'uuid', (c) => c.notNull())
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addPrimaryKeyConstraint('user_sites_pkey', ['user_id', 'site_id'])
    .addForeignKeyConstraint('user_sites_user_id_fkey', ['user_id'], 'users', ['id'])
    .addForeignKeyConstraint('user_sites_site_id_fkey', ['site_id'], 'sites', ['id'])
    .execute();
  await db.schema.createIndex('user_sites_site_idx').on('user_sites').column('site_id').execute();

  // Server-side sessions (A-11). Only the SHA-256 of the cookie value is stored. Logout and
  // expiry delete the row; rows are owned by their user (§6.2 allows the cascade).
  await db.schema
    .createTable('sessions')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`uuidv7()`))
    .addColumn('token_hash', 'text', (c) => c.notNull())
    .addColumn('user_id', 'uuid', (c) => c.notNull())
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('last_seen_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('expires_at', 'timestamptz', (c) => c.notNull())
    .addUniqueConstraint('sessions_token_hash_key', ['token_hash'])
    .addForeignKeyConstraint('sessions_user_id_fkey', ['user_id'], 'users', ['id'], (fk) =>
      fk.onDelete('cascade'),
    )
    .addCheckConstraint('sessions_token_hash_check', sql`token_hash ~ '^[0-9a-f]{64}$'`)
    .addCheckConstraint('sessions_expiry_check', sql`expires_at > created_at`)
    .execute();
  await db.schema.createIndex('sessions_user_idx').on('sessions').column('user_id').execute();
  await db.schema.createIndex('sessions_expires_idx').on('sessions').column('expires_at').execute();

  // Device keys `mq_<prefix>_<secret>` (§9). Only the SHA-256 of the whole key is stored;
  // the prefix identifies the key (and is the MQTT username). Revoked, never deleted.
  await db.schema
    .createTable('api_keys')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`uuidv7()`))
    .addColumn('name', 'text', (c) => c.notNull())
    .addColumn('prefix', 'text', (c) => c.notNull())
    .addColumn('key_hash', 'text', (c) => c.notNull())
    .addColumn('created_by', 'uuid', (c) => c.notNull())
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('revoked_at', 'timestamptz')
    .addColumn('last_used_at', 'timestamptz')
    .addUniqueConstraint('api_keys_prefix_key', ['prefix'])
    .addUniqueConstraint('api_keys_key_hash_key', ['key_hash'])
    .addForeignKeyConstraint('api_keys_created_by_fkey', ['created_by'], 'users', ['id'])
    .addCheckConstraint('api_keys_name_check', sql`name <> ''`)
    .addCheckConstraint('api_keys_prefix_check', sql`prefix ~ '^[a-z0-9]{8}$'`)
    .addCheckConstraint('api_keys_key_hash_check', sql`key_hash ~ '^[0-9a-f]{64}$'`)
    .execute();

  // Sites an API key may act on (A-23).
  await db.schema
    .createTable('api_key_sites')
    .addColumn('api_key_id', 'uuid', (c) => c.notNull())
    .addColumn('site_id', 'uuid', (c) => c.notNull())
    .addPrimaryKeyConstraint('api_key_sites_pkey', ['api_key_id', 'site_id'])
    .addForeignKeyConstraint('api_key_sites_api_key_id_fkey', ['api_key_id'], 'api_keys', ['id'])
    .addForeignKeyConstraint('api_key_sites_site_id_fkey', ['site_id'], 'sites', ['id'])
    .execute();
  await db.schema
    .createIndex('api_key_sites_site_idx')
    .on('api_key_sites')
    .column('site_id')
    .execute();

  // Global configurable codes (A-24). A code stays unique in its category even when archived,
  // so recorded history never points at two meanings.
  await db.schema
    .createTable('lookups')
    .addColumn('id', 'uuid', (c) => c.primaryKey())
    .addColumn('category', 'text', (c) => c.notNull())
    .addColumn('code', 'text', (c) => c.notNull())
    .addColumn('label', 'text', (c) => c.notNull())
    .addColumn('sort_order', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('version', 'integer', (c) => c.notNull().defaultTo(1))
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('archived_at', 'timestamptz')
    .addUniqueConstraint('lookups_category_code_key', ['category', 'code'])
    .addCheckConstraint(
      'lookups_category_check',
      sql`category in ('criticality', 'failure_problem', 'failure_cause', 'failure_remedy', 'labor_category', 'unit')`,
    )
    .addCheckConstraint('lookups_code_check', sql`code <> '' and code = upper(code)`)
    .addCheckConstraint('lookups_label_check', sql`label <> ''`)
    .execute();
  await db.schema
    .createIndex('lookups_list_idx')
    .on('lookups')
    .columns(['category', 'sort_order', 'id'])
    .execute();

  // Foreign keys deferred by 0001_platform. audit_events.actor_id has none: it holds a user id
  // or an API key id depending on actor_type.
  await db.schema
    .alterTable('audit_events')
    .addForeignKeyConstraint('audit_events_site_id_fkey', ['site_id'], 'sites', ['id'])
    .execute();
  await db.schema
    .alterTable('files')
    .addForeignKeyConstraint('files_site_id_fkey', ['site_id'], 'sites', ['id'])
    .execute();
  await db.schema
    .alterTable('files')
    .addForeignKeyConstraint('files_uploaded_by_fkey', ['uploaded_by'], 'users', ['id'])
    .execute();
}
