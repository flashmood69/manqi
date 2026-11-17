// The maintenance history of an asset (PRD AST-05, DECISIONS B-54): its work orders and their
// milestones, and its own status and lifecycle changes, newest first, 50 at a time.

import { useInfiniteQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import type { MessageKey } from '../../../shared/i18n/index.ts';
import { t } from '../../../shared/i18n/index.ts';
import type { AssetHistoryEntry, AssetStatus } from '../../../shared/schemas/assets.ts';
import type { ListResponse } from '../../../shared/schemas/common.ts';
import { woNumber } from '../../../shared/schemas/work-orders.ts';
import { Button } from '../../components/ui/button.tsx';
import { api } from '../../lib/api.ts';
import { formatInstant } from '../../lib/format.ts';
import { KIND_LABEL as WO_KIND_LABEL } from '../workorders/common.tsx';
import { ASSETS_KEY, STATUS_LABEL } from './common.tsx';

const PAGE = 50;

const LIFECYCLE_LABEL: Record<'create' | 'archive' | 'restore', MessageKey> = {
  create: 'assets.history.created',
  archive: 'assets.history.archived',
  restore: 'assets.history.restored',
};

/** What happened to the work order: completed, verified, cancelled or reopened. */
function milestone(entry: AssetHistoryEntry): string {
  if (entry.from_status === 'completed' && entry.to_status === 'in_progress') {
    return t('assets.history.wo_reopened');
  }
  if (entry.to_status === 'verified') return t('assets.history.wo_verified');
  if (entry.to_status === 'cancelled') return t('assets.history.wo_cancelled');
  return t('assets.history.wo_completed');
}

function assetStatus(status: string | null): string {
  return status && status in STATUS_LABEL ? t(STATUS_LABEL[status as AssetStatus]) : '—';
}

/** What an entry says, e.g. "Corrective work order created" (also the asset-history report). */
export function describeHistoryEntry(entry: AssetHistoryEntry): string {
  switch (entry.type) {
    case 'work_order_created':
      return t('assets.history.wo_created', {
        kind: entry.wo_kind ? t(WO_KIND_LABEL[entry.wo_kind]) : '',
      });
    case 'work_order_status':
      return milestone(entry);
    case 'asset_status':
      return t('assets.history.status', {
        from: assetStatus(entry.from_status),
        to: assetStatus(entry.to_status),
      });
    case 'asset_lifecycle':
      return entry.action ? t(LIFECYCLE_LABEL[entry.action]) : '';
  }
}

export function AssetHistory({ assetId, timeZone }: { assetId: string; timeZone: string }) {
  const history = useInfiniteQuery({
    queryKey: [...ASSETS_KEY, 'history', assetId],
    queryFn: ({ pageParam }) =>
      api<ListResponse<AssetHistoryEntry>>(
        `/assets/${assetId}/history?limit=${PAGE}&offset=${pageParam}`,
      ),
    initialPageParam: 0,
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce((n, p) => n + p.items.length, 0);
      return loaded < last.total ? loaded : undefined;
    },
  });
  const entries = history.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <section className="mt-8">
      <h2 className="text-lg font-semibold">{t('assets.history')}</h2>
      {history.isError && (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {t('common.load_error')}
        </p>
      )}
      {history.isSuccess && entries.length === 0 && (
        <p className="mt-2 text-muted-foreground">{t('assets.history_empty')}</p>
      )}
      {entries.length > 0 && (
        <ol className="mt-3 grid gap-3">
          {entries.map((e) => (
            <li key={`${e.type}-${e.id}`} className="border-l-2 pl-3">
              <p className="text-sm text-muted-foreground">
                {formatInstant(e.occurred_at, timeZone)} ·{' '}
                {e.actor_name ?? t('assets.history.system')}
              </p>
              <p>
                {e.wo_id && e.wo_number !== null && (
                  <>
                    <Link
                      to={`/work-orders/${e.wo_id}`}
                      className="font-medium underline-offset-4 hover:underline"
                    >
                      {woNumber(e.wo_number)}
                    </Link>{' '}
                    {e.wo_title}:{' '}
                  </>
                )}
                <span className={e.wo_id ? '' : 'font-medium'}>{describeHistoryEntry(e)}</span>
              </p>
              {e.note && <p className="whitespace-pre-wrap text-sm">{e.note}</p>}
            </li>
          ))}
        </ol>
      )}
      {history.hasNextPage && (
        <Button
          variant="outline"
          className="mt-3"
          disabled={history.isFetchingNextPage}
          onClick={() => void history.fetchNextPage()}
        >
          {t('assets.history_more')}
        </Button>
      )}
    </section>
  );
}
