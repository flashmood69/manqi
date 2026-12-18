// Who is notified of what (PRD MOB-06, DECISIONS B-11, B-30, B-70). Pure: the caller loads the
// site's managers and the request routing and writes the notifications. Nobody is notified of
// their own action. "Site managers" are the enabled Managers of the site, never Admins (who
// have no sites; they are reached through explicit request routes only, B-44).

import type { NotificationKind } from '../schemas/notifications.ts';
import type { WoPriority } from '../schemas/work-orders.ts';

export type NotificationPlan = { kind: NotificationKind; user_ids: string[] };

/** The fields of a work order that decide its notifications. */
export type WoNotificationState = { assignee_id: string | null; priority: WoPriority };

/** `ids` without duplicates and without the actor, sorted (stable recipients for tests). */
export function recipients(ids: readonly string[], actorId: string | null): string[] {
  return [...new Set(ids)].filter((id) => id !== actorId).sort();
}

/**
 * Notifications of a work order created (`before` null) or changed:
 * - `wo_assigned` to the new assignee whenever the assignee changes to someone;
 * - `wo_critical` to the assignee and the site's managers when the priority becomes Critical.
 * A WO assigned and made Critical at once gives the assignee both (two B-11 events).
 */
export function workOrderNotifications(input: {
  before: WoNotificationState | null;
  after: WoNotificationState;
  actorId: string | null;
  siteManagerIds: readonly string[];
}): NotificationPlan[] {
  const { before, after, actorId } = input;
  const plans: NotificationPlan[] = [];
  if (after.assignee_id !== null && after.assignee_id !== (before?.assignee_id ?? null)) {
    plans.push({ kind: 'wo_assigned', user_ids: recipients([after.assignee_id], actorId) });
  }
  if (after.priority === 'critical' && before?.priority !== 'critical') {
    const people = after.assignee_id === null ? [] : [after.assignee_id];
    plans.push({
      kind: 'wo_critical',
      user_ids: recipients([...people, ...input.siteManagerIds], actorId),
    });
  }
  return plans.filter((plan) => plan.user_ids.length > 0);
}

/**
 * A request moved to another category notifies the people newly responsible: those its new
 * routing reaches who were not reached under the old one (B-30). When both fall back to the
 * site's managers, nobody is told twice.
 */
export function recategorizedRecipients(input: {
  before: readonly string[];
  after: readonly string[];
  actorId: string | null;
}): string[] {
  const told = new Set(input.before);
  return recipients(
    input.after.filter((id) => !told.has(id)),
    input.actorId,
  );
}

/**
 * "Alert fired" (B-11, B-98): the site's managers and, when the alert joined or created a rule
 * work order that has an assignee, that assignee. The system fires alerts, so no one is left out
 * as the actor.
 */
export function alertFiredRecipients(input: {
  siteManagerIds: readonly string[];
  woAssigneeId: string | null;
}): string[] {
  const people = input.woAssigneeId === null ? [] : [input.woAssigneeId];
  return recipients([...input.siteManagerIds, ...people], null);
}
