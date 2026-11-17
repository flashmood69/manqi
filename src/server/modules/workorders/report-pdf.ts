// Everything the work-order PDF shows (DECISIONS B-16, B-75), read with the same service
// functions as the detail page, so the PDF can never show more than the user may see.

import type { WorkOrderListItem } from '../../../shared/schemas/work-orders.ts';
import type { FileStore } from '../../files/store.ts';
import { loadPhotos, type WorkOrderPdfData } from '../../pdf/work-order.ts';
import { listWoPartMovements } from '../inventory/movements.ts';
import { listChecklist } from './checklist.ts';
import { listEvents } from './events.ts';
import type { WorkOrdersContext } from './service.ts';

export async function workOrderPdfData(
  ctx: WorkOrdersContext,
  files: FileStore,
  wo: WorkOrderListItem,
): Promise<WorkOrderPdfData> {
  const [site, checklist, events, parts] = await Promise.all([
    ctx.db
      .selectFrom('sites')
      .select(['code', 'name', 'time_zone'])
      .where('id', '=', wo.site_id)
      .executeTakeFirstOrThrow(),
    listChecklist(ctx, wo.id),
    listEvents(ctx, wo.id),
    listWoPartMovements(ctx, wo.id),
  ]);
  const lookupIds = [
    wo.category_id,
    wo.failure_problem_id,
    wo.failure_cause_id,
    wo.failure_remedy_id,
    ...events.map((e) => e.labor_category_id),
  ].filter((id): id is string => id !== null);
  const labels = new Map(
    lookupIds.length === 0
      ? []
      : (
          await ctx.db
            .selectFrom('lookups')
            .select(['id', 'code', 'label'])
            .where('id', 'in', lookupIds)
            .execute()
        ).map((l) => [l.id, `${l.code} ${l.label}`]),
  );
  const photoIds = events
    .filter((e) => e.event_type === 'photo' && e.file_id !== null)
    .map((e) => e.file_id as string);
  const { photos, notShown } = await loadPhotos(ctx.db, files, photoIds);
  return {
    wo,
    site,
    labels,
    checklist,
    events,
    parts: parts.items,
    photos,
    photosNotShown: notShown,
  };
}
