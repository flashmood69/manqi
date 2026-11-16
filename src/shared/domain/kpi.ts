// KPI rules (DECISIONS B-18). Pure: no I/O, no clock — the caller passes the site's today.
// M6 adds PM compliance (B-60); M9 adds MTTR, backlog, workload and planned share here.

import type { WoStatus } from '../schemas/work-orders.ts';
import { addDays } from './pm.ts';

/** `pm.grace_days` (B-18); the default applies until an admin screen stores the setting. */
export const DEFAULT_PM_GRACE_DAYS = 3;

export const PM_COMPLIANCE_STATUSES = ['on_time', 'late', 'open', 'cancelled'] as const;
export type PmComplianceStatus = (typeof PM_COMPLIANCE_STATUSES)[number];

export type PmComplianceInput = {
  status: WoStatus;
  due_on: string;
  /** The site day on which the WO first reached `completed`; null if it never did. */
  completed_on: string | null;
};

/** The last day on which completing the WO still counts as on time: due + grace days. */
export function pmDeadline(dueOn: string, graceDays: number): string {
  return addDays(dueOn, graceDays);
}

/**
 * The compliance population of one PM work order (B-18, B-60):
 * - `cancelled`: its status is cancelled; shown apart, not in the rate;
 * - `on_time`: first completed on or before the deadline (a later reopening does not undo it);
 * - `late`: first completed after the deadline, or not completed and the deadline has passed;
 * - `open`: not completed, deadline not passed yet.
 */
export function pmComplianceStatus(
  wo: PmComplianceInput,
  today: string,
  graceDays: number,
): PmComplianceStatus {
  if (wo.status === 'cancelled') return 'cancelled';
  const deadline = pmDeadline(wo.due_on, graceDays);
  if (wo.completed_on !== null) return wo.completed_on <= deadline ? 'on_time' : 'late';
  return today > deadline ? 'late' : 'open';
}

export type PmComplianceCounts = {
  /** PM WOs due in the period, cancelled excluded: the denominator. */
  due: number;
  on_time: number;
  late: number;
  open: number;
  cancelled: number;
  /** on_time ÷ due, from 0 to 1; null when nothing was due. */
  rate: number | null;
};

/** Counts and rate of a set of PM work orders (B-18). */
export function pmComplianceSummary(statuses: readonly PmComplianceStatus[]): PmComplianceCounts {
  const counts = { on_time: 0, late: 0, open: 0, cancelled: 0 };
  for (const status of statuses) counts[status] += 1;
  const due = counts.on_time + counts.late + counts.open;
  return { due, ...counts, rate: due === 0 ? null : counts.on_time / due };
}
