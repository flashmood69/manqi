// /reports (PRD RPT-02–04, AST-05; DECISIONS B-73): PM compliance trend, MTTR, technician
// workload, backlog aging and asset history, with a period and a site filter kept in the URL.
// Admins and Managers see every report; Technicians only their own workload (PRD §13).

import { useSearchParams } from 'react-router';
import { can } from '../../../shared/domain/permissions.ts';
import { addDays } from '../../../shared/domain/pm.ts';
import { type MessageKey, t } from '../../../shared/i18n/index.ts';
import type { MttrGroup } from '../../../shared/schemas/reports.ts';
import { Button } from '../../components/ui/button.tsx';
import { Input, Label } from '../../components/ui/input.tsx';
import { todayIn } from '../../lib/calendar.ts';
import { useSession } from '../../session.tsx';
import { SELECT_CLASS, useSites } from '../assets/common.tsx';
import { previousMonth } from '../pm/PmCompliance.tsx';
import {
  AssetHistoryView,
  BacklogView,
  type Filters,
  MttrView,
  PmTrendView,
  WorkloadView,
} from './ReportViews.tsx';

export const REPORT_VIEWS = ['pm-trend', 'mttr', 'workload', 'backlog', 'asset-history'] as const;
export type ReportView = (typeof REPORT_VIEWS)[number];

const VIEW_LABEL: Record<ReportView, MessageKey> = {
  'pm-trend': 'reports.view.pm_trend',
  mttr: 'reports.view.mttr',
  workload: 'reports.view.workload',
  backlog: 'reports.view.backlog',
  'asset-history': 'reports.view.asset_history',
};

/** The last 12 full calendar months before `today`: the default of trends and history. */
export function lastTwelveMonths(today: string): { from: string; to: string } {
  const { to } = previousMonth(today);
  const [y = 1970, m = 1] = to.split('-').map(Number);
  const start = m === 12 ? `${y}-01-01` : `${y - 1}-${String(m + 1).padStart(2, '0')}-01`;
  return { from: start, to };
}

export function ReportsPage() {
  const { user } = useSession();
  const [params, setParams] = useSearchParams();
  const sites = useSites();
  const allReports = can(user, 'reports.view');
  const mayWorkload = can(user, 'workload.view');
  const views = REPORT_VIEWS.filter((v) => (v === 'workload' ? mayWorkload : allReports));

  if (views.length === 0) return <p className="p-6">{t('admin.not_allowed')}</p>;

  const requested = params.get('view') as ReportView | null;
  const view: ReportView =
    requested && views.includes(requested) ? requested : (views[0] as ReportView);
  const activeSites = (sites.data?.items ?? []).filter((s) => s.archived_at === null);
  const siteId = params.get('site_id') ?? '';
  const zone =
    activeSites.find((s) => s.id === siteId)?.time_zone ?? activeSites[0]?.time_zone ?? 'UTC';
  const today = todayIn(zone);
  const defaults =
    view === 'pm-trend' || view === 'asset-history'
      ? lastTwelveMonths(today)
      : previousMonth(today);
  const filters: Filters = {
    from: params.get('from') ?? defaults.from,
    to: params.get('to') ?? defaults.to,
    siteId,
  };
  const valid =
    filters.from !== '' &&
    filters.to !== '' &&
    filters.from <= filters.to &&
    filters.to < addDays(filters.from, 366);
  const usesPeriod = view !== 'backlog';

  function update(changes: Record<string, string>) {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    setParams(next, { replace: true });
  }

  return (
    <section className="mx-auto max-w-6xl p-4 sm:p-6">
      <h1 className="text-2xl font-semibold">{t('nav.reports')}</h1>
      {views.length > 1 && (
        <fieldset className="mt-4 flex flex-wrap gap-1">
          <legend className="sr-only">{t('reports.choose')}</legend>
          {views.map((v) => (
            <Button
              key={v}
              variant={view === v ? 'default' : 'outline'}
              aria-pressed={view === v}
              // Each report has its own default period.
              onClick={() => update({ view: v, from: '', to: '' })}
            >
              {t(VIEW_LABEL[v])}
            </Button>
          ))}
        </fieldset>
      )}
      <div className="mt-4 flex flex-wrap items-end gap-4">
        {usesPeriod && (
          <>
            <div className="grid gap-2">
              <Label htmlFor="report-from">{t('pm.compliance.from')}</Label>
              <Input
                id="report-from"
                type="date"
                value={filters.from}
                onChange={(e) => update({ from: e.target.value, to: filters.to })}
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="report-to">{t('pm.compliance.to')}</Label>
              <Input
                id="report-to"
                type="date"
                value={filters.to}
                onChange={(e) => update({ to: e.target.value, from: filters.from })}
              />
            </div>
          </>
        )}
        {activeSites.length > 1 && view !== 'asset-history' && (
          <div className="grid gap-2">
            <Label htmlFor="report-site">{t('wo.field.site')}</Label>
            <select
              id="report-site"
              className={SELECT_CLASS}
              value={siteId}
              onChange={(e) => update({ site_id: e.target.value })}
            >
              <option value="">{t('parts.all_my_sites')}</option>
              {activeSites.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.code})
                </option>
              ))}
            </select>
          </div>
        )}
      </div>
      {usesPeriod && !valid ? (
        <p role="alert" className="mt-4 text-sm text-destructive">
          {t('reports.invalid_period')}
        </p>
      ) : (
        <>
          {view === 'pm-trend' && <PmTrendView filters={filters} />}
          {view === 'mttr' && (
            <MttrView
              filters={filters}
              group={(params.get('group') === 'location' ? 'location' : 'asset') as MttrGroup}
              onGroup={(g) => update({ group: g === 'asset' ? '' : g })}
            />
          )}
          {view === 'workload' && <WorkloadView filters={filters} />}
          {view === 'backlog' && <BacklogView siteId={siteId} />}
          {view === 'asset-history' && (
            <AssetHistoryView
              filters={filters}
              assetId={params.get('asset_id') ?? ''}
              includeChildren={params.get('children') === 'true'}
              onChange={update}
            />
          )}
        </>
      )}
    </section>
  );
}
