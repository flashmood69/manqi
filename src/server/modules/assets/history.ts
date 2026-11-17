// The maintenance history of an asset (PRD AST-05, DECISIONS B-34, B-54): its work orders, their
// milestones, and its own status and lifecycle changes, newest first. One read over existing
// records — status changes come from `asset.status` audit events (B-34), and only the fields
// shown here are read from audit details.

import { sql } from 'kysely';
import { can } from '../../../shared/domain/permissions.ts';
import { AppError } from '../../../shared/errors.ts';
import type {
  AssetHistoryEntry,
  AssetHistoryQuery,
  AssetHistoryType,
} from '../../../shared/schemas/assets.ts';
import type { ListResponse } from '../../../shared/schemas/common.ts';
import type { WoKind, WoStatus } from '../../../shared/schemas/work-orders.ts';
import type { AssetsContext } from './service.ts';

type Row = {
  id: string;
  type: AssetHistoryType;
  occurred_at: Date;
  actor_name: string | null;
  wo_id: string | null;
  wo_number: number | null;
  wo_title: string | null;
  wo_kind: WoKind | null;
  wo_status: WoStatus | null;
  from_status: string | null;
  to_status: string | null;
  action: AssetHistoryEntry['action'];
  note: string | null;
};

/**
 * Every history entry of the assets, unordered (a parameterized UNION ALL), each with the asset
 * it belongs to. The asset page reads one asset; the asset-history report (B-73) a subtree.
 */
export function historyEntries(assetIds: readonly string[]) {
  const ids = sql`${[...assetIds]}::uuid[]`;
  const texts = sql`${[...assetIds]}::text[]`;
  return sql<Row & { asset_id: string }>`
    select wo.id, 'work_order_created' as type, wo.created_at as occurred_at,
      u.name as actor_name, wo.id as wo_id, wo.number as wo_number, wo.title as wo_title,
      wo.kind as wo_kind, wo.status as wo_status, null::text as from_status,
      null::text as to_status, null::text as action, null::text as note, wo.asset_id
    from work_orders wo
    left join users u on u.id = wo.created_by
    where wo.asset_id = any(${ids})
    union all
    select e.id, 'work_order_status', e.occurred_at, u.name, wo.id, wo.number, wo.title,
      wo.kind, wo.status, e.from_status, e.to_status, null, e.body, wo.asset_id
    from wo_events e
    join work_orders wo on wo.id = e.wo_id
    join users u on u.id = e.user_id
    where wo.asset_id = any(${ids})
      and e.event_type = 'status_change'
      and (e.to_status in ('completed', 'verified', 'cancelled')
        or (e.from_status = 'completed' and e.to_status = 'in_progress'))
    union all
    select ae.id, 'asset_status', ae.occurred_at, u.name, null, null, null, null, null,
      ae.details->>'from', ae.details->>'to', null, ae.details->>'note', ae.entity_id::uuid
    from audit_events ae
    left join users u on ae.actor_type = 'user' and u.id = ae.actor_id
    where ae.entity_type = 'asset' and ae.entity_id = any(${texts})
      and ae.action = 'asset.status'
    union all
    select ae.id, 'asset_lifecycle', ae.occurred_at, u.name, null, null, null, null, null,
      null, null, substring(ae.action from 7), null, ae.entity_id::uuid
    from audit_events ae
    left join users u on ae.actor_type = 'user' and u.id = ae.actor_id
    where ae.entity_type = 'asset' and ae.entity_id = any(${texts})
      and ae.action in ('asset.create', 'asset.archive', 'asset.restore')
  `;
}

/** The history of an asset the user may view in full (staff of its site); newest first. */
export async function assetHistory(
  ctx: AssetsContext,
  id: string,
  query: AssetHistoryQuery,
): Promise<ListResponse<AssetHistoryEntry>> {
  const asset = await ctx.db
    .selectFrom('assets')
    .select('site_id')
    .where('id', '=', id)
    .executeTakeFirst();
  if (!asset || !can(ctx.user, 'assets.view', { site_id: asset.site_id })) {
    throw new AppError('NOT_FOUND', 'Asset not found.', { id });
  }
  const counted = await sql<{ total: number }>`
    select count(*)::int as total from (${historyEntries([id])}) h
  `.execute(ctx.db);
  const { rows } = await sql<Row & { asset_id: string }>`
    select * from (${historyEntries([id])}) h
    order by occurred_at desc, id desc
    limit ${query.limit} offset ${query.offset}
  `.execute(ctx.db);
  return {
    items: rows.map(({ asset_id: _assetId, ...row }) => ({
      ...row,
      occurred_at: row.occurred_at.toISOString(),
    })),
    total: counted.rows[0]?.total ?? 0,
  };
}
