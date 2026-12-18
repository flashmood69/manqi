// Preventive maintenance (PRD PM-01, PM-02, PM-04, PM-05; DECISIONS B-59, B-60): the schedules
// of the user's sites with their next due date, the forecast of the next 90 days grouped by
// week, and (for Admins and Managers) PM compliance. Staff read; Admins and Managers of a site
// add and change its schedules.

import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { can } from '../../../shared/domain/permissions.ts';
import { t } from '../../../shared/i18n/index.ts';
import type { ListResponse } from '../../../shared/schemas/common.ts';
import type { PmForecast, PmForecastItem, PmSchedule } from '../../../shared/schemas/pm.ts';
import { woNumber } from '../../../shared/schemas/work-orders.ts';
import { ExportButtons } from '../../admin/ImportExport.tsx';
import { Button } from '../../components/ui/button.tsx';
import { Input, Label } from '../../components/ui/input.tsx';
import { api } from '../../lib/api.ts';
import { mondayOf } from '../../lib/calendar.ts';
import { formatDay, formatNumber } from '../../lib/format.ts';
import { useSession } from '../../session.tsx';
import { SELECT_CLASS, useSites } from '../assets/common.tsx';
import { meterText, PM_KEY } from './common.tsx';
import { PmCompliance } from './PmCompliance.tsx';
import { PmScheduleDialog } from './PmScheduleDialog.tsx';
import { PmScheduleTable } from './PmScheduleTable.tsx';

function Loading({ query }: { query: { isPending: boolean; isError: boolean } }) {
  if (query.isPending) return <p className="mt-4 text-muted-foreground">{t('common.loading')}</p>;
  if (query.isError) {
    return (
      <p role="alert" className="mt-4 text-destructive">
        {t('common.load_error')}
      </p>
    );
  }
  return null;
}

function Schedules({ siteId }: { siteId: string }) {
  const [q, setQ] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const params = new URLSearchParams({ include_archived: String(showArchived) });
  if (siteId) params.set('site_id', siteId);
  if (q.trim()) params.set('q', q.trim());
  const path = `/pm-schedules?${params.toString()}`;
  const list = useQuery({
    queryKey: [...PM_KEY, 'schedules', path],
    queryFn: () => api<ListResponse<PmSchedule>>(`${path}&limit=1000`),
  });
  const items = list.data?.items ?? [];
  return (
    <>
      <div className="mt-4 flex flex-wrap items-end gap-4">
        <div className="grid gap-2">
          <Label htmlFor="pm-filter-q">{t('pm.search')}</Label>
          <Input id="pm-filter-q" type="search" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={showArchived}
            onChange={(e) => setShowArchived(e.target.checked)}
            className="size-4"
          />
          {t('common.show_archived')}
        </label>
        <ExportButtons path={path} />
      </div>
      <Loading query={list} />
      {list.data && items.length === 0 && (
        <p className="mt-4 text-muted-foreground">{t('pm.empty')}</p>
      )}
      {items.length > 0 && <PmScheduleTable schedules={items} showAsset />}
    </>
  );
}

/** Occurrences grouped by the Monday of their week; overdue ones first, in their own group. */
function groups(
  items: PmForecastItem[],
): { key: string; title: string; items: PmForecastItem[] }[] {
  const result: { key: string; title: string; items: PmForecastItem[] }[] = [];
  const overdue = items.filter((i) => i.overdue);
  if (overdue.length > 0) result.push({ key: 'overdue', title: t('pm.overdue'), items: overdue });
  for (const item of items.filter((i) => !i.overdue)) {
    const monday = mondayOf(item.due_on);
    let group = result.find((g) => g.key === monday);
    if (!group) {
      group = { key: monday, title: t('pm.week_of', { date: formatDay(monday) }), items: [] };
      result.push(group);
    }
    group.items.push(item);
  }
  return result;
}

function Forecast({ siteId }: { siteId: string }) {
  const path = siteId ? `/pm-forecast?site_id=${siteId}` : '/pm-forecast';
  const forecast = useQuery({
    queryKey: [...PM_KEY, 'forecast', path],
    queryFn: () => api<PmForecast>(path),
  });
  const items = forecast.data?.items ?? [];
  const meter = forecast.data?.meter ?? [];
  return (
    <>
      <p className="mt-4 text-sm text-muted-foreground">{t('pm.forecast_hint')}</p>
      <div className="mt-4">
        <ExportButtons path={path} />
      </div>
      <Loading query={forecast} />
      {forecast.data?.truncated && (
        <p role="status" className="mt-4 text-sm">
          {t('pm.forecast_truncated')}
        </p>
      )}
      {forecast.data && items.length === 0 && (
        <p className="mt-4 text-muted-foreground">{t('pm.forecast_empty')}</p>
      )}
      {meter.length > 0 && (
        <section className="mt-6" aria-labelledby="pm-forecast-meter">
          <div className="border-b pb-1">
            <h2 id="pm-forecast-meter" className="text-base font-semibold">
              {t('pm.forecast_meter')}
            </h2>
            <p className="text-sm text-muted-foreground">{t('pm.forecast_meter_hint')}</p>
          </div>
          <ul className="divide-y">
            {meter.map((m) => (
              <li key={m.schedule_id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2">
                <span className="min-w-40 flex-1">
                  <Link to={`/assets/${m.asset_id}`} className="font-medium underline">
                    {m.asset_code}
                  </Link>{' '}
                  ·{' '}
                  {t('pm.forecast_meter_line', {
                    template: m.template_name,
                    due: meterText(m.due_value, m.unit),
                    now: m.value === null ? '—' : meterText(m.value, m.unit),
                  })}
                </span>
                <span className="text-sm text-muted-foreground">
                  {m.estimated_minutes === null
                    ? '—'
                    : t('wo.minutes', { count: m.estimated_minutes })}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {groups(items).map((group) => {
        const minutes = group.items.reduce((sum, i) => sum + (i.estimated_minutes ?? 0), 0);
        return (
          <section key={group.key} className="mt-6" aria-label={group.title}>
            <div className="flex flex-wrap items-baseline justify-between gap-2 border-b pb-1">
              <h2 className="text-base font-semibold">{group.title}</h2>
              <p className="text-sm text-muted-foreground">
                {t('pm.week_total', {
                  count: group.items.length,
                  hours: formatNumber(Math.round(minutes / 6) / 10),
                })}
              </p>
            </div>
            <ul className="divide-y">
              {group.items.map((i) => (
                <li
                  key={`${i.schedule_id}-${i.due_on}`}
                  className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2"
                >
                  <span className="w-28 whitespace-nowrap">{formatDay(i.due_on)}</span>
                  <span className="min-w-40 flex-1">
                    <Link to={`/assets/${i.asset_id}`} className="font-medium underline">
                      {i.asset_code}
                    </Link>{' '}
                    · {i.template_name}
                  </span>
                  <span className="text-sm text-muted-foreground">
                    {i.estimated_minutes === null
                      ? '—'
                      : t('wo.minutes', { count: i.estimated_minutes })}
                  </span>
                  <span className="text-sm">
                    {i.wo ? (
                      <Link to={`/work-orders/${i.wo.id}`} className="underline">
                        {woNumber(i.wo.number)}
                      </Link>
                    ) : i.estimated ? (
                      t('pm.estimated')
                    ) : (
                      t('pm.not_generated')
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </>
  );
}

export function PmPage() {
  const { user } = useSession();
  const [params, setParams] = useSearchParams();
  const [adding, setAdding] = useState(false);
  const sites = useSites();
  const mayReport = can(user, 'reports.view');
  const requested = params.get('view');
  const view =
    requested === 'forecast' || (requested === 'compliance' && mayReport) ? requested : 'schedules';
  const siteId = params.get('site_id') ?? '';
  const activeSites = (sites.data?.items ?? []).filter((s) => s.archived_at === null);

  if (!can(user, 'pm.view')) return <p className="p-6">{t('admin.not_allowed')}</p>;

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
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold">{t('nav.pm')}</h1>
        <div className="flex flex-wrap gap-2">
          {can(user, 'pm_templates.view') && (
            <Button asChild variant="outline">
              <Link to="/pm/templates">{t('pm_templates.title')}</Link>
            </Button>
          )}
          {can(user, 'pm.manage') && <Button onClick={() => setAdding(true)}>{t('pm.add')}</Button>}
        </div>
      </div>
      <div className="mt-4 flex flex-wrap items-end gap-4">
        <fieldset className="flex gap-1">
          <legend className="sr-only">{t('pm.view')}</legend>
          <Button
            variant={view === 'schedules' ? 'default' : 'outline'}
            aria-pressed={view === 'schedules'}
            onClick={() => update({ view: '' })}
          >
            {t('pm.schedules')}
          </Button>
          <Button
            variant={view === 'forecast' ? 'default' : 'outline'}
            aria-pressed={view === 'forecast'}
            onClick={() => update({ view: 'forecast' })}
          >
            {t('pm.forecast')}
          </Button>
          {mayReport && (
            <Button
              variant={view === 'compliance' ? 'default' : 'outline'}
              aria-pressed={view === 'compliance'}
              onClick={() => update({ view: 'compliance' })}
            >
              {t('pm.compliance')}
            </Button>
          )}
        </fieldset>
        {activeSites.length > 1 && (
          <div className="grid gap-2">
            <Label htmlFor="pm-filter-site">{t('wo.field.site')}</Label>
            <select
              id="pm-filter-site"
              className={SELECT_CLASS}
              value={siteId}
              onChange={(e) => update({ site_id: e.target.value })}
            >
              <option value="">{t('wo.filter.any')}</option>
              {activeSites.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.code}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>
      {view === 'schedules' && <Schedules siteId={siteId} />}
      {view === 'forecast' && <Forecast siteId={siteId} />}
      {view === 'compliance' && (
        <PmCompliance
          siteId={siteId}
          timeZone={
            activeSites.find((s) => s.id === siteId)?.time_zone ??
            activeSites[0]?.time_zone ??
            'UTC'
          }
        />
      )}
      {adding && <PmScheduleDialog schedule={null} asset={null} onClose={() => setAdding(false)} />}
    </section>
  );
}
