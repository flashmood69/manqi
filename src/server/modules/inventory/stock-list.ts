// Stock lists of the user's sites (PRD INV-02, INV-04; DECISIONS B-64, B-65): every stock row
// (`GET /parts/stock`, also the stock CSV export) or only the low ones (`GET /parts/low-stock`:
// a current crossing, `low_since`). Archived parts and sites are left out of the low-stock list
// (nobody reorders them) and of the stock list unless `include_archived`.

import type { ListResponse } from '../../../shared/schemas/common.ts';
import type { StockItem, StockListQuery } from '../../../shared/schemas/inventory.ts';
import { siteScope } from '../../http/authorize.ts';
import { type InventoryContext, toPartStock } from './parts.ts';

export async function listStock(
  ctx: InventoryContext,
  query: StockListQuery,
  options: { lowOnly: boolean },
): Promise<ListResponse<StockItem>> {
  const scope = siteScope(ctx.user);
  let sites = scope;
  if (query.site_id !== undefined) {
    sites = scope === null || scope.includes(query.site_id) ? [query.site_id] : [];
  }
  if (sites?.length === 0) return { items: [], total: 0 };
  let base = ctx.db
    .selectFrom('part_stock as s')
    .innerJoin('parts as p', 'p.id', 's.part_id')
    .innerJoin('sites as st', 'st.id', 's.site_id');
  if (options.lowOnly) base = base.where('s.low_since', 'is not', null);
  if (options.lowOnly || !query.include_archived) {
    base = base.where('p.archived_at', 'is', null).where('st.archived_at', 'is', null);
  }
  if (sites !== null) base = base.where('s.site_id', 'in', sites);
  const { total } = await base
    .select((eb) => eb.fn.countAll<number>().as('total'))
    .executeTakeFirstOrThrow();
  const rows = await base
    .innerJoin('lookups as u', 'u.id', 'p.unit_id')
    .selectAll('s')
    .select(['st.code as site_code', 'p.code', 'p.name', 'u.code as unit_code'])
    .orderBy('st.code')
    .orderBy('p.code')
    .limit(query.limit)
    .offset(query.offset)
    .execute();
  return {
    items: rows.map((r) => ({
      part_id: r.part_id,
      code: r.code,
      name: r.name,
      unit_code: r.unit_code,
      stock: toPartStock(r),
    })),
    total: Number(total),
  };
}
