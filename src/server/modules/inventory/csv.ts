// Parts and stock CSV import (PRD PLT-04, INV-01, INV-02; DECISIONS B-10, B-26, B-65).
//
// Parts (`code, name, unit`): the global catalog; `code` is the natural key and `unit` a `unit`
// lookup code. Admins and Managers import (`parts_catalog.manage`).
//
// Stock (`site, part, reorder_point, on_hand`): one row per part and site, the natural key.
// A left-out column keeps the stored value. An empty `reorder_point` clears it; an empty
// `on_hand` keeps the stock. A different `on_hand` is a counted quantity: the import writes an
// `adjust` movement for the difference with the reason "CSV import", so the ledger stays the
// truth (B-61). Admins import any site, Managers only rows of their own sites (`parts.manage`).

import { sql } from 'kysely';
import { z } from 'zod';
import {
  hasQuantityPrecision,
  nextLowSince,
  QUANTITY_MAX,
} from '../../../shared/domain/inventory.ts';
import { can } from '../../../shared/domain/permissions.ts';
import { newId } from '../../../shared/ids.ts';
import { codeSchema, textSchema } from '../../../shared/schemas/common.ts';
import type { ImportRowError } from '../../../shared/schemas/import.ts';
import { audit, changedFields, userActor } from '../../audit.ts';
import type { Importer, PlannedRow } from '../../import/framework.ts';

export const PART_COLUMNS = ['code', 'name', 'unit'] as const;
export const STOCK_COLUMNS = ['site', 'part', 'reorder_point', 'on_hand'] as const;

/** The reason of the adjustments a stock import writes. */
export const IMPORT_REASON = 'CSV import';

/** Codes in a cell: trimmed and upper-cased, like the API stores them. */
const codeCell = codeSchema;

/** An empty cell (null) or a quantity ≥ 0 with at most 3 decimals ("12.5"). */
const quantityCell = z
  .string()
  .trim()
  .transform((v, ctx) => {
    if (v === '') return null;
    const value = Number(v);
    if (!/^\d+(\.\d+)?$/.test(v) || !Number.isFinite(value)) {
      ctx.addIssue({ code: 'custom', message: 'must be a number of 0 or more, like 12.5' });
      return z.NEVER;
    }
    if (value > QUANTITY_MAX || !hasQuantityPrecision(value)) {
      ctx.addIssue({ code: 'custom', message: 'must have at most 3 decimals and fit 14 digits' });
      return z.NEVER;
    }
    return value;
  });

// ---------------------------------------------------------------------------------------------
// Parts

const partRowSchema = z.object({ code: codeCell, name: textSchema(), unit: codeCell });
type PartRow = z.infer<typeof partRowSchema>;

type PartPlan = {
  unit_id: string;
  existing: { id: string; name: string; unit_id: string; version: number } | null;
};

export const partsImporter: Importer<PartRow, PartPlan, null> = {
  required: PART_COLUMNS,
  optional: [],
  rowSchema: partRowSchema,
  key: (row) => row.code,
  keyColumn: 'code',
  lock: async (trx) => {
    await sql`lock table parts in share row exclusive mode`.execute(trx);
  },
  plan: async (trx, _ctx, rows) => {
    const units = await trx
      .selectFrom('lookups')
      .select(['id', 'code', 'archived_at'])
      .where('category', '=', 'unit')
      .execute();
    const unitByCode = new Map(units.map((u) => [u.code, u]));
    const codes = rows.map((r) => r.data.code);
    const existing =
      codes.length === 0
        ? []
        : await trx
            .selectFrom('parts')
            .select(['id', 'code', 'name', 'unit_id', 'version'])
            .where('code', 'in', codes)
            .execute();
    const byCode = new Map(existing.map((p) => [p.code, p]));
    const ids = existing.map((p) => p.id);
    const moved = new Set(
      ids.length === 0
        ? []
        : (
            await trx
              .selectFrom('stock_movements')
              .select('part_id')
              .distinct()
              .where('part_id', 'in', ids)
              .execute()
          ).map((m) => m.part_id),
    );

    return rows.map(({ row, data }): PlannedRow<PartRow, PartPlan> => {
      const part = byCode.get(data.code) ?? null;
      const unit = unitByCode.get(data.unit);
      if (!unit) return { row, errors: [{ row, column: 'unit', message: 'unknown unit code' }] };
      const unitChanges = part === null || part.unit_id !== unit.id;
      if (unitChanges && unit.archived_at !== null) {
        return { row, errors: [{ row, column: 'unit', message: 'the unit is archived' }] };
      }
      if (part && unitChanges && moved.has(part.id)) {
        return {
          row,
          errors: [
            {
              row,
              column: 'unit',
              message: 'the part has stock movements in its unit, so the unit cannot change',
            },
          ],
        };
      }
      const extra = { unit_id: unit.id, existing: part };
      if (!part) return { row, data, action: 'create', extra };
      const same = part.name === data.name && !unitChanges;
      return { row, data, action: same ? 'unchanged' : 'update', extra };
    });
  },
  apply: async (trx, ctx, rows) => {
    const actor = { now: ctx.now, actor: userActor(ctx.user) };
    for (const { data, extra } of rows) {
      const searchText = `${data.code}\n${data.name}`.toLowerCase();
      if (extra.existing === null) {
        const id = newId();
        await trx
          .insertInto('parts')
          .values({
            id,
            code: data.code,
            name: data.name,
            unit_id: extra.unit_id,
            search_text: searchText,
            created_at: ctx.now,
            updated_at: ctx.now,
          })
          .execute();
        await audit(trx, actor, {
          action: 'part.create',
          entity_type: 'part',
          entity_id: id,
          details: { code: data.code, name: data.name, unit_id: extra.unit_id, via: 'import' },
        });
      } else {
        const before = extra.existing;
        const changes = changedFields(before, { name: data.name, unit_id: extra.unit_id });
        await trx
          .updateTable('parts')
          .set({
            name: data.name,
            unit_id: extra.unit_id,
            search_text: searchText,
            version: before.version + 1,
            updated_at: ctx.now,
          })
          .where('id', '=', before.id)
          .execute();
        await audit(trx, actor, {
          action: 'part.update',
          entity_type: 'part',
          entity_id: before.id,
          details: { changes, via: 'import' },
        });
      }
    }
    return null;
  },
};

// ---------------------------------------------------------------------------------------------
// Stock

const stockRowSchema = z.object({
  site: codeCell,
  part: codeCell,
  reorder_point: quantityCell,
  on_hand: quantityCell,
});
type StockRow = z.infer<typeof stockRowSchema>;

type StockPlan = {
  site_id: string;
  part: { id: string; code: string };
  existing: {
    id: string;
    on_hand: number;
    reorder_point: number | null;
    low_since: Date | null;
    version: number;
  } | null;
  /** The reorder point after the import. */
  reorder_point: number | null;
  /** The signed change of `on_hand` (0: none). */
  delta: number;
};

/** The stock importer; `present` are the file's columns (a left-out column keeps values). */
export function stockImporter(present: ReadonlySet<string>): Importer<StockRow, StockPlan, null> {
  return {
    required: ['site', 'part'],
    optional: ['reorder_point', 'on_hand'],
    rowSchema: stockRowSchema,
    key: (row) => `${row.site}\n${row.part}`,
    keyColumn: 'part',
    lock: async (trx) => {
      // Movements change part_stock: they wait until the import is written.
      await sql`lock table part_stock in share row exclusive mode`.execute(trx);
    },
    plan: async (trx, ctx, rows) => {
      const sites = await trx.selectFrom('sites').select(['id', 'code']).execute();
      const siteByCode = new Map(sites.map((s) => [s.code, s]));
      const codes = [...new Set(rows.map((r) => r.data.part))];
      const parts =
        codes.length === 0
          ? []
          : await trx
              .selectFrom('parts')
              .select(['id', 'code', 'archived_at'])
              .where('code', 'in', codes)
              .execute();
      const partByCode = new Map(parts.map((p) => [p.code, p]));
      const partIds = parts.map((p) => p.id);
      const stock =
        partIds.length === 0
          ? []
          : await trx
              .selectFrom('part_stock')
              .select([
                'id',
                'part_id',
                'site_id',
                'on_hand',
                'reorder_point',
                'low_since',
                'version',
              ])
              .where('part_id', 'in', partIds)
              .execute();
      const stockByKey = new Map(stock.map((s) => [`${s.site_id}\n${s.part_id}`, s]));

      return rows.map(({ row, data }): PlannedRow<StockRow, StockPlan> => {
        const fail = (column: string, message: string) => ({
          row,
          errors: [{ row, column, message }] as ImportRowError[],
        });
        const site = siteByCode.get(data.site);
        if (!site) return fail('site', 'unknown site code');
        if (!can(ctx.user, 'parts.manage', { site_id: site.id })) {
          return fail('site', 'you do not manage the stock of this site');
        }
        const part = partByCode.get(data.part);
        if (!part) return fail('part', 'unknown part code');
        const existing = stockByKey.get(`${site.id}\n${part.id}`) ?? null;

        const reorderPoint = present.has('reorder_point')
          ? data.reorder_point
          : (existing?.reorder_point ?? null);
        const target = present.has('on_hand') && data.on_hand !== null ? data.on_hand : null;
        const onHand = existing?.on_hand ?? 0;
        const delta = target === null ? 0 : Math.round((target - onHand) * 1000) / 1000;
        const reorderChanges = existing
          ? existing.reorder_point !== reorderPoint
          : reorderPoint !== null;

        // An archived part keeps its stock correctable, but is not stocked anywhere new and
        // gets no new reorder point (B-62, B-63).
        if (part.archived_at !== null && (!existing || reorderChanges)) {
          return fail('part', 'the part is archived; restore it first');
        }
        const extra = { site_id: site.id, part, existing, reorder_point: reorderPoint, delta };
        if (!existing) return { row, data, action: 'create', extra };
        const same = !reorderChanges && delta === 0;
        return { row, data, action: same ? 'unchanged' : 'update', extra };
      });
    },
    apply: async (trx, ctx, rows) => {
      const actor = { now: ctx.now, actor: userActor(ctx.user) };
      for (const { extra } of rows) {
        const before = extra.existing;
        const onHand = Math.round(((before?.on_hand ?? 0) + extra.delta) * 1000) / 1000;
        const lowSince = nextLowSince(
          onHand,
          extra.reorder_point,
          before?.low_since ?? null,
          ctx.now,
        );
        let stockId: string;
        if (!before) {
          stockId = newId();
          await trx
            .insertInto('part_stock')
            .values({
              id: stockId,
              part_id: extra.part.id,
              site_id: extra.site_id,
              reorder_point: extra.reorder_point,
              low_since: lowSince,
              created_at: ctx.now,
              updated_at: ctx.now,
            })
            .execute();
          await audit(trx, actor, {
            action: 'part_stock.create',
            entity_type: 'part_stock',
            entity_id: stockId,
            site_id: extra.site_id,
            details: {
              part_id: extra.part.id,
              part_code: extra.part.code,
              reorder_point: extra.reorder_point,
              via: 'import',
            },
          });
        } else {
          stockId = before.id;
          if (before.reorder_point !== extra.reorder_point) {
            await trx
              .updateTable('part_stock')
              .set({
                // Together, so a cleared reorder point never leaves a crossing behind.
                reorder_point: extra.reorder_point,
                low_since: lowSince,
                version: before.version + 1,
                updated_at: ctx.now,
              })
              .where('id', '=', stockId)
              .execute();
            await audit(trx, actor, {
              action: 'part_stock.update',
              entity_type: 'part_stock',
              entity_id: stockId,
              site_id: extra.site_id,
              details: {
                part_id: extra.part.id,
                part_code: extra.part.code,
                changes: {
                  reorder_point: { from: before.reorder_point, to: extra.reorder_point },
                },
                via: 'import',
              },
            });
          }
        }
        if (extra.delta !== 0) {
          const movementId = newId();
          await trx
            .insertInto('stock_movements')
            .values({
              id: movementId,
              part_id: extra.part.id,
              site_id: extra.site_id,
              movement_type: 'adjust',
              quantity: extra.delta,
              reason: IMPORT_REASON,
              user_id: ctx.user.id,
              occurred_at: ctx.now,
              created_at: ctx.now,
            })
            .execute();
          await trx
            .updateTable('part_stock')
            .set({ on_hand: sql<number>`on_hand + ${extra.delta}`, updated_at: ctx.now })
            .where('id', '=', stockId)
            .execute();
          await audit(trx, actor, {
            action: 'stock.adjust',
            entity_type: 'stock_movement',
            entity_id: movementId,
            site_id: extra.site_id,
            details: {
              part_id: extra.part.id,
              part_code: extra.part.code,
              quantity: extra.delta,
              reason: IMPORT_REASON,
              via: 'import',
            },
          });
        }
        await trx
          .updateTable('part_stock')
          .set({ low_since: lowSince })
          .where('id', '=', stockId)
          .execute();
      }
      return null;
    },
  };
}
