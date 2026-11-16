// Notifications of work orders (DECISIONS B-11, B-70): "assigned to you" and "now Critical",
// written in the transaction of the change that caused them. The rules are pure
// (`workOrderNotifications()` in shared/domain/notifications.ts); this loads the site's
// managers and writes the rows.

import {
  type WoNotificationState,
  workOrderNotifications,
} from '../../../shared/domain/notifications.ts';
import { woNumber } from '../../../shared/schemas/work-orders.ts';
import type { Db } from '../../db/connection.ts';
import { notify, siteManagerIds } from '../notifications/service.ts';

/**
 * Notifies about a work order created (`before` null) or changed by `actorId` (null: the
 * system, e.g. PM generation). Call it inside the change's transaction.
 */
export async function notifyWorkOrder(
  trx: Db,
  now: Date,
  input: {
    before: WoNotificationState | null;
    after: WoNotificationState & { id: string; site_id: string; number: number; title: string };
    actorId: string | null;
  },
): Promise<void> {
  const { after } = input;
  const becomesCritical = after.priority === 'critical' && input.before?.priority !== 'critical';
  const plans = workOrderNotifications({
    before: input.before,
    after,
    actorId: input.actorId,
    // Only loaded when needed.
    siteManagerIds: becomesCritical ? await siteManagerIds(trx, after.site_id) : [],
  });
  for (const plan of plans) {
    await notify(trx, now, {
      user_ids: plan.user_ids,
      kind: plan.kind,
      site_id: after.site_id,
      entity_type: 'work_order',
      entity_id: after.id,
      params: { number: woNumber(after.number), title: after.title },
    });
  }
}
