// Pieces shared by the asset pages: labels, status badge and the reference data they load.

import { useQuery } from '@tanstack/react-query';
import type { MessageKey } from '../../../shared/i18n/index.ts';
import { t } from '../../../shared/i18n/index.ts';
import type { AssetType } from '../../../shared/schemas/asset-types.ts';
import type { AssetKind, AssetStatus } from '../../../shared/schemas/assets.ts';
import type { ListResponse } from '../../../shared/schemas/common.ts';
import type { Lookup } from '../../../shared/schemas/lookups.ts';
import type { Site } from '../../../shared/schemas/sites.ts';
import { api } from '../../lib/api.ts';
import { cn } from '../../lib/utils.ts';

/** Every asset query starts with this key, so one invalidation refreshes them all. */
export const ASSETS_KEY = ['assets'] as const;

export const SELECT_CLASS =
  'h-11 w-full rounded-md border bg-background px-3 text-base disabled:bg-muted md:text-sm';

export const KIND_LABEL: Record<AssetKind, MessageKey> = {
  location: 'assets.kind.location',
  equipment: 'assets.kind.equipment',
  component: 'assets.kind.component',
};

export const STATUS_LABEL: Record<AssetStatus, MessageKey> = {
  operational: 'assets.status.operational',
  degraded: 'assets.status.degraded',
  down: 'assets.status.down',
  decommissioned: 'assets.status.decommissioned',
};

const STATUS_CLASS: Record<AssetStatus, string> = {
  operational: 'border-emerald-600 text-emerald-800 dark:text-emerald-300',
  degraded: 'border-amber-600 text-amber-800 dark:text-amber-300',
  down: 'border-red-600 bg-red-50 text-red-800 dark:bg-transparent dark:text-red-300',
  decommissioned: 'border-muted-foreground text-muted-foreground',
};

/** The status as text in a coloured outline: the colour is never the only signal. */
export function StatusBadge({ status }: { status: AssetStatus }) {
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap',
        STATUS_CLASS[status],
      )}
    >
      {t(STATUS_LABEL[status])}
    </span>
  );
}

/** The user's sites (all of them for admins), archived ones included for labels. */
export function useSites() {
  return useQuery({
    queryKey: ['sites', { showArchived: true }],
    queryFn: () => api<ListResponse<Site>>('/sites?include_archived=true&limit=500'),
  });
}

/** All asset types, archived included: labels for existing assets, choices filtered later. */
export function useAssetTypes() {
  return useQuery({
    queryKey: ['asset-types', { showArchived: true }],
    queryFn: () => api<ListResponse<AssetType>>('/asset-types?include_archived=true&limit=1000'),
  });
}

/** All criticality lookups, archived included, in their sort order. */
export function useCriticalities() {
  return useQuery({
    queryKey: ['lookups', { category: 'criticality', showArchived: true }],
    queryFn: () =>
      api<ListResponse<Lookup>>('/lookups?category=criticality&include_archived=true&limit=1000'),
  });
}
