// Asset registry (ARCHITECTURE §7, PRD AST-01–06): asset_types and the assets tree.
// Also adds the `work_category` lookup list (DECISIONS B-30).

import { type Kysely, sql } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('lookups').dropConstraint('lookups_category_check').execute();
  await db.schema
    .alterTable('lookups')
    .addCheckConstraint(
      'lookups_category_check',
      sql`category in ('criticality', 'failure_problem', 'failure_cause', 'failure_remedy', 'labor_category', 'unit', 'work_category')`,
    )
    .execute();

  // Global, like lookups (A-24): one classification for all sites. `field_defs` is validated
  // by the shared zod schema; the code is matched by imports and cannot change (like B-23).
  await db.schema
    .createTable('asset_types')
    .addColumn('id', 'uuid', (c) => c.primaryKey())
    .addColumn('op_id', 'uuid')
    .addColumn('code', 'text', (c) => c.notNull())
    .addColumn('name', 'text', (c) => c.notNull())
    .addColumn('field_defs', 'jsonb', (c) => c.notNull().defaultTo(sql`'[]'::jsonb`))
    .addColumn('default_work_category_id', 'uuid', (c) => c.references('lookups.id'))
    .addColumn('version', 'integer', (c) => c.notNull().defaultTo(1))
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('archived_at', 'timestamptz')
    .addUniqueConstraint('asset_types_code_key', ['code'])
    .addUniqueConstraint('asset_types_op_id_key', ['op_id'])
    .addCheckConstraint('asset_types_code_check', sql`code <> '' and code = upper(code)`)
    .addCheckConstraint('asset_types_name_check', sql`name <> ''`)
    .addCheckConstraint('asset_types_field_defs_check', sql`jsonb_typeof(field_defs) = 'array'`)
    .execute();

  // One self-referencing tree per site; `kind` separates locations, equipment and components.
  // The code is unique in the whole installation, archived assets included, because the QR
  // URL /a/<CODE> names no site (DECISIONS B-20, B-31). Cycle and kind-ordering rules live in
  // shared/domain/assets.ts; the composite foreign key keeps every parent in the same site.
  await db.schema
    .createTable('assets')
    .addColumn('id', 'uuid', (c) => c.primaryKey())
    .addColumn('op_id', 'uuid')
    .addColumn('site_id', 'uuid', (c) => c.notNull().references('sites.id'))
    .addColumn('parent_id', 'uuid')
    .addColumn('kind', 'text', (c) => c.notNull())
    .addColumn('type_id', 'uuid', (c) => c.references('asset_types.id'))
    .addColumn('code', 'text', (c) => c.notNull())
    .addColumn('name', 'text', (c) => c.notNull())
    .addColumn('status', 'text', (c) => c.notNull().defaultTo('operational'))
    .addColumn('criticality_id', 'uuid', (c) => c.references('lookups.id'))
    .addColumn('custom_fields', 'jsonb', (c) => c.notNull().defaultTo(sql`'{}'::jsonb`))
    // Lower-case code, name and custom field values, written by the service for ILIKE search.
    .addColumn('search_text', 'text', (c) => c.notNull().defaultTo(''))
    .addColumn('version', 'integer', (c) => c.notNull().defaultTo(1))
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('archived_at', 'timestamptz')
    .addUniqueConstraint('assets_code_key', ['code'])
    .addUniqueConstraint('assets_op_id_key', ['op_id'])
    // Target of the same-site parent key below.
    .addUniqueConstraint('assets_id_site_key', ['id', 'site_id'])
    .addForeignKeyConstraint('assets_parent_fkey', ['parent_id', 'site_id'], 'assets', [
      'id',
      'site_id',
    ])
    .addCheckConstraint('assets_kind_check', sql`kind in ('location', 'equipment', 'component')`)
    .addCheckConstraint(
      'assets_status_check',
      sql`status in ('operational', 'degraded', 'down', 'decommissioned')`,
    )
    // Codes appear in URLs and on labels: same format as site and lookup codes (B-23).
    .addCheckConstraint('assets_code_check', sql`code ~ '^[A-Z0-9][A-Z0-9_-]{0,31}$'`)
    .addCheckConstraint('assets_name_check', sql`name <> ''`)
    .addCheckConstraint('assets_custom_fields_check', sql`jsonb_typeof(custom_fields) = 'object'`)
    .execute();
  await db.schema
    .createIndex('assets_site_parent_idx')
    .on('assets')
    .columns(['site_id', 'parent_id'])
    .execute();
}
