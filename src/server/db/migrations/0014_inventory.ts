// Parts and inventory (ARCHITECTURE §7, PRD INV-01–04, DECISIONS B-15, B-61): the global
// parts catalog, stock per part and site, asset ↔ part links and the append-only stock ledger.
//
// `part_stock.on_hand` always equals the sum of its ledger rows: every movement inserts one
// `stock_movements` row and applies the same signed quantity to `on_hand` with a relative
// update, in one transaction (ARCHITECTURE §6.2).

import { type Kysely, sql } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  // Global, like asset types (A-24, B-61): one catalog, stocked per site. The unit is a `unit`
  // lookup, so quantities read the same in every site and report.
  await db.schema
    .createTable('parts')
    .addColumn('id', 'uuid', (c) => c.primaryKey())
    .addColumn('op_id', 'uuid')
    .addColumn('code', 'text', (c) => c.notNull())
    .addColumn('name', 'text', (c) => c.notNull())
    .addColumn('unit_id', 'uuid', (c) => c.notNull().references('lookups.id'))
    // Lower-case code and name, written by the service for ILIKE search.
    .addColumn('search_text', 'text', (c) => c.notNull().defaultTo(''))
    .addColumn('version', 'integer', (c) => c.notNull().defaultTo(1))
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('archived_at', 'timestamptz')
    .addUniqueConstraint('parts_code_key', ['code'])
    .addUniqueConstraint('parts_op_id_key', ['op_id'])
    // Same format as asset codes: CSV imports and links match parts by code.
    .addCheckConstraint('parts_code_check', sql`code ~ '^[A-Z0-9][A-Z0-9_-]{0,31}$'`)
    .addCheckConstraint('parts_name_check', sql`name <> ''`)
    .execute();

  // One stock record per part and site (B-15). `on_hand` has no lower bound: whether it may go
  // negative is the `inventory.allow_negative` setting, checked by the service. A null
  // `reorder_point` means no threshold; `low_since` marks the current low-stock crossing.
  await db.schema
    .createTable('part_stock')
    .addColumn('id', 'uuid', (c) => c.primaryKey())
    .addColumn('part_id', 'uuid', (c) => c.notNull().references('parts.id'))
    .addColumn('site_id', 'uuid', (c) => c.notNull().references('sites.id'))
    .addColumn('on_hand', sql`numeric(14,3)`, (c) => c.notNull().defaultTo(0))
    .addColumn('reorder_point', sql`numeric(14,3)`)
    .addColumn('low_since', 'timestamptz')
    .addColumn('version', 'integer', (c) => c.notNull().defaultTo(1))
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    // Target of the ledger's foreign key below.
    .addUniqueConstraint('part_stock_part_site_key', ['part_id', 'site_id'])
    .addCheckConstraint('part_stock_reorder_point_check', sql`reorder_point >= 0`)
    .addCheckConstraint(
      'part_stock_low_since_check',
      sql`low_since is null or reorder_point is not null`,
    )
    .execute();
  await db.schema.createIndex('part_stock_site_idx').on('part_stock').column('site_id').execute();

  // Parts that fit an asset (INV-01). A plain link like request_routes: unlinking deletes the
  // row. A work order's informational "required parts" are its asset's links (B-03, B-61).
  await db.schema
    .createTable('asset_parts')
    .addColumn('asset_id', 'uuid', (c) => c.notNull().references('assets.id'))
    .addColumn('part_id', 'uuid', (c) => c.notNull().references('parts.id'))
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addPrimaryKeyConstraint('asset_parts_pkey', ['asset_id', 'part_id'])
    .execute();
  await db.schema.createIndex('asset_parts_part_idx').on('asset_parts').column('part_id').execute();

  // The append-only ledger (B-15). `quantity` is the signed change of `on_hand`. Consumption
  // and returns name the work order (same site); they are not copied into wo_events (B-61).
  await db.schema
    .createTable('stock_movements')
    .addColumn('id', 'uuid', (c) => c.primaryKey())
    .addColumn('op_id', 'uuid')
    .addColumn('part_id', 'uuid', (c) => c.notNull())
    .addColumn('site_id', 'uuid', (c) => c.notNull())
    .addColumn('movement_type', 'text', (c) => c.notNull())
    .addColumn('quantity', sql`numeric(14,3)`, (c) => c.notNull())
    .addColumn('reason', 'text')
    .addColumn('wo_id', 'uuid')
    .addColumn('user_id', 'uuid', (c) => c.notNull().references('users.id'))
    .addColumn('occurred_at', 'timestamptz', (c) => c.notNull())
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addUniqueConstraint('stock_movements_op_id_key', ['op_id'])
    .addForeignKeyConstraint('stock_movements_stock_fkey', ['part_id', 'site_id'], 'part_stock', [
      'part_id',
      'site_id',
    ])
    .addForeignKeyConstraint('stock_movements_wo_fkey', ['wo_id', 'site_id'], 'work_orders', [
      'id',
      'site_id',
    ])
    .addCheckConstraint(
      'stock_movements_type_check',
      sql`movement_type in ('receive', 'adjust', 'consume', 'return')`,
    )
    .addCheckConstraint(
      'stock_movements_quantity_check',
      sql`case movement_type
        when 'consume' then quantity < 0
        when 'adjust' then quantity <> 0
        else quantity > 0
      end`,
    )
    .addCheckConstraint(
      'stock_movements_reason_check',
      sql`(reason is not null) = (movement_type = 'adjust') and trim(coalesce(reason, 'x')) <> ''`,
    )
    .addCheckConstraint(
      'stock_movements_wo_check',
      sql`(wo_id is not null) = (movement_type in ('consume', 'return'))`,
    )
    .execute();
  await db.schema
    .createIndex('stock_movements_stock_idx')
    .on('stock_movements')
    .columns(['part_id', 'site_id', 'occurred_at'])
    .execute();
  await db.schema
    .createIndex('stock_movements_wo_idx')
    .on('stock_movements')
    .column('wo_id')
    .where(sql.ref('wo_id'), 'is not', null)
    .execute();
}
