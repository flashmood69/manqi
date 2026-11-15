// Pieces shared by the work-order screens: labels, badges, and the reference data they load.

import { useQuery } from '@tanstack/react-query';
import type { WoTransitionName } from '../../../shared/domain/workorder.ts';
import type { MessageKey } from '../../../shared/i18n/index.ts';
import { t } from '../../../shared/i18n/index.ts';
import type {
  Assignee,
  WoHoldReason,
  WoKind,
  WoStatus,
} from '../../../shared/schemas/work-orders.ts';
import { api } from '../../lib/api.ts';
import { cn } from '../../lib/utils.ts';
import { PRIORITY_LABEL } from '../requests/common.tsx';

export { PRIORITY_LABEL };

/** Every work-order query starts with this key, so one invalidation refreshes them all. */
export const WO_KEY = ['work-orders'] as const;

export const WO_STATUS_LABEL: Record<WoStatus, MessageKey> = {
  open: 'wo.status.open',
  in_progress: 'wo.status.in_progress',
  on_hold: 'wo.status.on_hold',
  completed: 'wo.status.completed',
  verified: 'wo.status.verified',
  cancelled: 'wo.status.cancelled',
};

export const HOLD_REASON_LABEL: Record<WoHoldReason, MessageKey> = {
  parts: 'wo.hold.parts',
  access: 'wo.hold.access',
  other: 'wo.hold.other',
};

export const KIND_LABEL: Record<WoKind, MessageKey> = {
  corrective: 'wo.kind.corrective',
  preventive: 'wo.kind.preventive',
};

export const TRANSITION_LABEL: Record<WoTransitionName, MessageKey> = {
  start: 'wo.transition.start',
  hold: 'wo.transition.hold',
  resume: 'wo.transition.resume',
  complete: 'wo.transition.complete',
  verify: 'wo.transition.verify',
  reopen: 'wo.transition.reopen',
  cancel: 'wo.transition.cancel',
};

/** The status label; on hold for parts reads "Pending parts" (WO-03). */
export function statusLabel(status: WoStatus, holdReason: WoHoldReason | null): string {
  if (status === 'on_hold' && holdReason === 'parts') return t('wo.status.pending_parts');
  return t(WO_STATUS_LABEL[status]);
}

const STATUS_CLASS: Record<WoStatus, string> = {
  open: 'border-sky-600 text-sky-800 dark:text-sky-300',
  in_progress: 'border-indigo-600 text-indigo-800 dark:text-indigo-300',
  on_hold: 'border-amber-600 text-amber-800 dark:text-amber-300',
  completed: 'border-emerald-600 text-emerald-800 dark:text-emerald-300',
  verified:
    'border-emerald-700 bg-emerald-50 text-emerald-900 dark:bg-transparent dark:text-emerald-300',
  cancelled: 'border-muted-foreground text-muted-foreground',
};

/** The status as text in a coloured outline: the colour is never the only signal. */
export function WoStatusBadge({
  status,
  holdReason = null,
}: {
  status: WoStatus;
  holdReason?: WoHoldReason | null;
}) {
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap',
        STATUS_CLASS[status],
      )}
    >
      {statusLabel(status, holdReason)}
    </span>
  );
}

/** Enabled technicians of a site, for assigning (only for those who may plan it). */
export function useAssignees(siteId: string | null, enabled: boolean) {
  return useQuery({
    queryKey: ['work-orders', 'assignees', siteId],
    queryFn: () => api<Assignee[]>(`/work-orders/assignees?site_id=${siteId}`),
    enabled: enabled && siteId !== null && siteId !== '',
  });
}
