// /my-work: the work orders assigned to the signed-in user that are not finished, most urgent
// first (DECISIONS B-03, B-46). Each opens the technician's execute screen /my-work/:id (B-77).
// Read from the offline store (ARCHITECTURE §10, B-82), online or not.

import { Link } from 'react-router';
import { t } from '../../../shared/i18n/index.ts';
import { type WorkOrderListItem, woNumber } from '../../../shared/schemas/work-orders.ts';
import { todayIn } from '../../lib/calendar.ts';
import { formatDay } from '../../lib/format.ts';
import { useSyncStatus, useWorkPackage } from '../../offline/useWorkPackage.ts';
import { OutboxWarning } from '../sync/OutboxWarning.tsx';
import { PRIORITY_LABEL, WoStatusBadge } from './common.tsx';

export function MyWorkPage() {
  const work = useWorkPackage();
  const sync = useSyncStatus();
  const pkg = work.data?.pkg ?? null;
  // Nothing stored yet and the first sync still running: wait for it.
  const loading = work.isPending || (pkg === null && sync.running && !sync.settled);
  /** Due before today in the work order's site. */
  function overdue(wo: WorkOrderListItem): boolean {
    const site = (pkg?.sites ?? []).find((s) => s.id === wo.site_id);
    return wo.due_on !== null && site !== undefined && wo.due_on < todayIn(site.time_zone);
  }

  return (
    <section className="mx-auto max-w-3xl p-4 sm:p-6">
      <h1 className="text-2xl font-semibold">{t('my_work.title')}</h1>
      {sync.running && <OutboxWarning withLink />}
      {loading ? (
        <p className="mt-4 text-muted-foreground">{t('common.loading')}</p>
      ) : work.isError ? (
        <p role="alert" className="mt-4 text-destructive">
          {t('common.load_error')}
        </p>
      ) : pkg === null ? (
        <p role="status" className="mt-4 text-muted-foreground">
          {t('offline.not_on_device')}
        </p>
      ) : pkg.work_orders.length === 0 ? (
        <p className="mt-4 text-muted-foreground">{t('my_work.empty')}</p>
      ) : (
        <ul className="mt-4 grid gap-3">
          {pkg.work_orders.map((wo) => (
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
