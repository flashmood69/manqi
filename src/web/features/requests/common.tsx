// Pieces shared by the request screens: labels, the status badge and the work categories.

import { useQuery } from '@tanstack/react-query';
import type { MessageKey } from '../../../shared/i18n/index.ts';
import { t } from '../../../shared/i18n/index.ts';
import type { ListResponse } from '../../../shared/schemas/common.ts';
import type { Lookup } from '../../../shared/schemas/lookups.ts';
import type { RequestStatus } from '../../../shared/schemas/requests.ts';
import type { WoPriority } from '../../../shared/schemas/work-orders.ts';
import { api } from '../../lib/api.ts';
import { cn } from '../../lib/utils.ts';

/** Every request query starts with this key, so one invalidation refreshes them all. */
export const REQUESTS_KEY = ['work-requests'] as const;

export const REQUEST_STATUS_LABEL: Record<RequestStatus, MessageKey> = {
  new: 'requests.status.new',
  converted: 'requests.status.converted',
  rejected: 'requests.status.rejected',
};

export const PRIORITY_LABEL: Record<WoPriority, MessageKey> = {
  critical: 'wo.priority.critical',
  high: 'wo.priority.high',
  medium: 'wo.priority.medium',
  low: 'wo.priority.low',
};

const STATUS_CLASS: Record<RequestStatus, string> = {
  new: 'border-sky-600 text-sky-800 dark:text-sky-300',
  converted: 'border-emerald-600 text-emerald-800 dark:text-emerald-300',
  rejected: 'border-muted-foreground text-muted-foreground',
};

/** The status as text in a coloured outline: the colour is never the only signal. */
export function RequestStatusBadge({ status }: { status: RequestStatus }) {
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap',
        STATUS_CLASS[status],
      )}
    >
      {t(REQUEST_STATUS_LABEL[status])}
    </span>
  );
}

/** All work categories, archived included (labels of old requests), in their sort order. */
export function useWorkCategories() {
  return useQuery({
    queryKey: ['lookups', { category: 'work_category', showArchived: true }],
    queryFn: () =>
      api<ListResponse<Lookup>>('/lookups?category=work_category&include_archived=true&limit=1000'),
  });
}

/** The label of a category id, `—` when there is none. */
export function categoryLabel(categories: Lookup[] | undefined, id: string | null): string {
  if (id === null) return '—';
  return categories?.find((c) => c.id === id)?.label ?? '—';
}
