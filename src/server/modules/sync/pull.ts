// `GET /sync/pull` (ARCHITECTURE §10, PRD MOB-02, DECISIONS B-06, B-81): the signed-in user's
// offline work package, built from the same read functions as the online screens, so it shows
// exactly what the user may see online.

import { DEFAULT_COMPLETION_SETTINGS } from '../../../shared/domain/completion.ts';
import { DEFAULT_INVENTORY_SETTINGS } from '../../../shared/domain/inventory.ts';
import { DEFAULT_WORK_ORDER_SETTINGS } from '../../../shared/domain/workorder.ts';
import type { AssetDetail } from '../../../shared/schemas/assets.ts';
import type { SessionUser } from '../../../shared/schemas/auth.ts';
import { type Part, partListQuerySchema } from '../../../shared/schemas/inventory.ts';
import {
  SYNC_ASSET_RECENT_WORK_ORDERS,
  type SyncAsset,
  type SyncPull,
} from '../../../shared/schemas/sync.ts';
import { WO_OPEN_STATUSES, workOrderListQuerySchema } from '../../../shared/schemas/work-orders.ts';
import type { Db } from '../../db/connection.ts';
import { getAsset } from '../assets/service.ts';
import { listAssetParts } from '../inventory/asset-parts.ts';
import { listWoPartMovements } from '../inventory/movements.ts';
import { listParts } from '../inventory/parts.ts';
import { listLookups } from '../lookups/service.ts';
import { listSites } from '../sites/service.ts';
import { listChecklist } from '../workorders/checklist.ts';
import { listEvents } from '../workorders/events.ts';
import { listWorkOrders } from '../workorders/list.ts';

export type SyncContext = { db: Db; now: Date; user: SessionUser };

/** Most work orders a work package carries (the list route's largest page). */
const MAX_WORK_ORDERS = 500;

export async function pullWorkPackage(ctx: SyncContext): Promise<SyncPull> {
  const { items: workOrders } = await listWorkOrders(
    ctx,
    workOrderListQuerySchema.parse({
      assignee_id: 'me',
      status: WO_OPEN_STATUSES.join(','),
      limit: String(MAX_WORK_ORDERS),
    }),
  );

  const checklistItems: SyncPull['checklist_items'] = [];
  const events: SyncPull['events'] = [];
  const partMovements: SyncPull['part_movements'] = [];
  for (const wo of workOrders) {
    checklistItems.push(...(await listChecklist(ctx, wo.id)));
    events.push(...(await listEvents(ctx, wo.id)));
    partMovements.push(...(await listWoPartMovements(ctx, wo.id)).items);
  }

  const assets: SyncAsset[] = [];
  const assetParts: SyncPull['asset_parts'] = [];
  const assetIds = [...new Set(workOrders.flatMap((wo) => (wo.asset_id ? [wo.asset_id] : [])))];
  for (const assetId of assetIds) {
    // Staff of the work order's site see the full asset (with its parent path).
    const asset = (await getAsset(ctx, assetId)) as AssetDetail;
    const recent = await listWorkOrders(
      ctx,
      workOrderListQuerySchema.parse({
        asset_id: assetId,
        sort: '-number',
        limit: String(SYNC_ASSET_RECENT_WORK_ORDERS),
      }),
    );
    assets.push({ ...asset, recent_work_orders: recent.items });
    const linked = await listAssetParts(ctx, assetId);
    assetParts.push(...linked.items.map((p) => ({ ...p, asset_id: assetId })));
  }

  const parts: Part[] = [];
  for (let offset = 0; ; ) {
    const page = await listParts(ctx, partListQuerySchema.parse({ limit: '500', offset }));
    parts.push(...page.items);
    offset += page.items.length;
    if (page.items.length === 0 || offset >= page.total) break;
  }

  const lookups = await listLookups(ctx, { include_archived: false, limit: 10_000, offset: 0 });
  const sites = await listSites(ctx, { include_archived: false, limit: 10_000, offset: 0 });

  return {
    server_time: ctx.now.toISOString(),
    user: ctx.user,
    sites: sites.items,
    settings: {
      work_orders: DEFAULT_WORK_ORDER_SETTINGS,
      completion: DEFAULT_COMPLETION_SETTINGS,
      inventory: DEFAULT_INVENTORY_SETTINGS,
    },
    work_orders: workOrders,
    checklist_items: checklistItems,
    events,
    part_movements: partMovements,
    assets,
    asset_parts: assetParts,
    parts,
    lookups: lookups.items,
  };
}
