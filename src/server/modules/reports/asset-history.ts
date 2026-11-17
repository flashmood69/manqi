// Asset history report (PRD AST-05, RPT-01; DECISIONS B-54, B-73): the maintenance history of an
// asset, or of the asset and everything below it, optionally limited to site days of its site,
// newest first. Same entries as the asset page (B-54), each naming its asset.

import { sql } from 'kysely';
import { sitePeriod } from '../../../shared/domain/kpi.ts';
import { can } from '../../../shared/domain/permissions.ts';
import { AppError } from '../../../shared/errors.ts';
import type {
  AssetHistoryReport,
  AssetHistoryReportQuery,
} from '../../../shared/schemas/reports.ts';
import { historyEntries } from '../assets/history.ts';
import type { ReportsContext } from './common.ts';

export async function getAssetHistoryReport(
  ctx: ReportsContext,
  query: AssetHistoryReportQuery,
): Promise<AssetHistoryReport> {
  const asset = await ctx.db
    .selectFrom('assets as a')
    .innerJoin('sites as s', 's.id', 'a.site_id')
    .select(['a.id', 'a.code', 'a.name', 'a.site_id', 's.code as site_code', 's.time_zone'])
    .where('a.id', '=', query.asset_id)
    .executeTakeFirst();
  if (!asset || !can(ctx.user, 'reports.view', { site_id: asset.site_id })) {
    throw new AppError('NOT_FOUND', 'Asset not found.', { id: query.asset_id });
  }

  // The asset, and with `include_children` every descendant (archived ones too).
  const ids = query.include_children
    ? (
        await sql<{ id: string }>`
          with recursive tree(id) as (
            select ${asset.id}::uuid
            union
            select a.id from assets a join tree t on a.parent_id = t.id
          )
          select id from tree
        `.execute(ctx.db)
      ).rows.map((r) => r.id)
    : [asset.id];

  const from =
    query.from === undefined ? null : sitePeriod(query.from, query.from, asset.time_zone).from;
  const to = query.to === undefined ? null : sitePeriod(query.to, query.to, asset.time_zone).to;
  const filtered = sql`
    select h.*, a.code as asset_code, a.name as asset_name
    from (${historyEntries(ids)}) h
    join assets a on a.id = h.asset_id
    where (${from}::timestamptz is null or h.occurred_at >= ${from}::timestamptz)
      and (${to}::timestamptz is null or h.occurred_at < ${to}::timestamptz)
  `;
  const counted = await sql<{ total: number }>`
    select count(*)::int as total from (${filtered}) f
  `.execute(ctx.db);
  const { rows } = await sql<AssetHistoryReport['items'][number] & { occurred_at: Date }>`
    select * from (${filtered}) f
    order by occurred_at desc, id desc
    limit ${query.limit} offset ${query.offset}
  `.execute(ctx.db);

  return {
    asset: {
      id: asset.id,
      code: asset.code,
      name: asset.name,
      site_code: asset.site_code,
      time_zone: asset.time_zone,
    },
    include_children: query.include_children,
    assets: ids.length,
    items: rows.map((row) => ({ ...row, occurred_at: row.occurred_at.toISOString() })),
    total: counted.rows[0]?.total ?? 0,
  };
}
