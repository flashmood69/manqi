// /my-work: the work orders assigned to the signed-in user that are not finished, most urgent
// first (DECISIONS B-03, B-46). Each opens the technician's execute screen /my-work/:id (B-77);
// the offline module (M11) builds on both.

import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { t } from '../../../shared/i18n/index.ts';
import type { ListResponse } from '../../../shared/schemas/common.ts';
import {
  WO_OPEN_STATUSES,
  type WorkOrderListItem,
  woNumber,
} from '../../../shared/schemas/work-orders.ts';
import { api } from '../../lib/api.ts';
import { todayIn } from '../../lib/calendar.ts';
import { formatDay } from '../../lib/format.ts';
import { useSites } from '../assets/common.tsx';
import { PRIORITY_LABEL, WO_KEY, WoStatusBadge } from './common.tsx';

export function MyWorkPage() {
  const sites = useSites();
  const list = useQuery({
    queryKey: [...WO_KEY, 'mine'],
    queryFn: () =>
      api<ListResponse<WorkOrderListItem>>(
        `/work-orders?assignee_id=me&status=${WO_OPEN_STATUSES.join(',')}&limit=200`,
      ),
  });
  /** Due before today in the work order's site. */
  function overdue(wo: WorkOrderListItem): boolean {
    const site = (sites.data?.items ?? []).find((s) => s.id === wo.site_id);
    return wo.due_on !== null && site !== undefined && wo.due_on < todayIn(site.time_zone);
  }

  return (
    <section className="mx-auto max-w-3xl p-4 sm:p-6">
      <h1 className="text-2xl font-semibold">{t('my_work.title')}</h1>
      {list.isPending ? (
        <p className="mt-4 text-muted-foreground">{t('common.loading')}</p>
      ) : list.isError ? (
        <p role="alert" className="mt-4 text-destructive">
          {t('common.load_error')}
        </p>
      ) : list.data.items.length === 0 ? (
        <p className="mt-4 text-muted-foreground">{t('my_work.empty')}</p>
      ) : (
        <ul className="mt-4 grid gap-3">
          {list.data.items.map((wo) => (
            <li key={wo.id}>
              <Link
                to={`/my-work/${wo.id}`}
                className="block min-h-16 rounded-lg border p-4 hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
              >
                <span className="text-sm text-muted-foreground">{woNumber(wo.number)}</span>
                <span className="block text-lg font-medium">{wo.title}</span>
                {wo.asset_code && (
                  <span className="block">
                    {wo.asset_code} · {wo.asset_name}
                  </span>
                )}
                <span className="mt-2 flex flex-wrap items-center gap-2 text-sm">
                  <WoStatusBadge status={wo.status} holdReason={wo.hold_reason} />
                  <span>{t(PRIORITY_LABEL[wo.priority])}</span>
                  {wo.due_on &&
                    (overdue(wo) ? (
                      <span className="font-medium text-destructive">
                        {t('tech.overdue')}: {formatDay(wo.due_on)}
                      </span>
                    ) : (
                      <span className="text-muted-foreground">
                        {t('wo.field.due')}: {formatDay(wo.due_on)}
                      </span>
                    ))}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
