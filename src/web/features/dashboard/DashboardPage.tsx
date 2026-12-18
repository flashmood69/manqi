// The operations dashboard at / (PRD RPT-01, DECISIONS B-18, B-72): open work by priority and
// age, overdue PM work, asset health and (from M13) alerts, for the user's sites or one of
// them. Staff of a site; Requesters have no dashboard and land on their requests instead.

import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router';
import { BACKLOG_AGE_BANDS, type BacklogAgeBand } from '../../../shared/domain/kpi.ts';
import { can } from '../../../shared/domain/permissions.ts';
import { type MessageKey, t } from '../../../shared/i18n/index.ts';
import { ASSET_STATUSES } from '../../../shared/schemas/assets.ts';
import type { Dashboard } from '../../../shared/schemas/dashboard.ts';
import { WO_PRIORITIES, woNumber } from '../../../shared/schemas/work-orders.ts';
import { Label } from '../../components/ui/input.tsx';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../components/ui/table.tsx';
import { api } from '../../lib/api.ts';
import { formatDay, formatInstant, formatNumber } from '../../lib/format.ts';
import { useSession } from '../../session.tsx';
import { SELECT_CLASS, useSites } from '../assets/common.tsx';

/** Refreshed by work-order and asset events (B-66 `INVALIDATES`). */
export const DASHBOARD_KEY = ['dashboard'] as const;

export const BAND_LABEL: Record<BacklogAgeBand, MessageKey> = {
  '0_7': 'dashboard.band.0_7',
  '8_30': 'dashboard.band.8_30',
  '31_90': 'dashboard.band.31_90',
  over_90: 'dashboard.band.over_90',
};

function Card({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    // min-w-0: a grid item may shrink below its table, which then scrolls inside the card
    // instead of widening the page on phones.
    <section aria-labelledby={id} className="min-w-0 rounded-lg border p-4">
      <h2 id={id} className="text-lg font-semibold">
        {title}
      </h2>
      {children}
    </section>
  );
}

function withSite(path: string, siteId: string): string {
  if (!siteId) return path;
  return `${path}${path.includes('?') ? '&' : '?'}site_id=${siteId}`;
}

function OpenWork({ data, siteId }: { data: Dashboard['open_work']; siteId: string }) {
  return (
    <Card id="dashboard-open-work" title={t('dashboard.open_work', { count: data.total })}>
      <Table className="mt-2">
        <TableHeader>
          <TableRow>
            <TableHead>{t('dashboard.priority')}</TableHead>
            {BACKLOG_AGE_BANDS.map((band) => (
              <TableHead key={band} className="text-right">
                {t(BAND_LABEL[band])}
              </TableHead>
            ))}
            <TableHead className="text-right">{t('dashboard.total')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {WO_PRIORITIES.map((p) => (
            <TableRow key={p}>
              <TableCell>
                <Link to={withSite(`/work-orders?priority=${p}`, siteId)} className="underline">
                  {t(`wo.priority.${p}`)}
                </Link>
              </TableCell>
              {BACKLOG_AGE_BANDS.map((band) => (
                <TableCell key={band} className="text-right">
                  {data.cells[p][band]}
                </TableCell>
              ))}
              <TableCell className="text-right font-medium">{data.by_priority[p]}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <p className="mt-2 text-sm text-muted-foreground">{t('dashboard.open_work_explained')}</p>
    </Card>
  );
}

function OverduePm({ data, siteId }: { data: Dashboard['overdue_pm']; siteId: string }) {
  return (
    <Card id="dashboard-overdue-pm" title={t('dashboard.overdue_pm', { count: data.total })}>
      {data.total === 0 ? (
        <p className="mt-2 text-sm text-muted-foreground">{t('dashboard.overdue_pm_none')}</p>
      ) : (
        <ul className="mt-2 grid gap-1 text-sm">
          {data.items.map((wo) => (
            <li key={wo.id}>
              <Link to={`/work-orders/${wo.id}`} className="underline">
                {woNumber(wo.number)}
              </Link>{' '}
              {wo.title}
              {wo.asset_code && ` · ${wo.asset_code}`}
              {' · '}
              {t('dashboard.due', { day: formatDay(wo.due_on) })}
            </li>
          ))}
        </ul>
      )}
      {data.total > data.items.length && (
        <p className="mt-2 text-sm">
          <Link to={withSite('/pm?view=forecast', siteId)} className="underline">
            {t('dashboard.view_all', { count: data.total })}
          </Link>
        </p>
      )}
    </Card>
  );
}

function AssetHealth({ data }: { data: Dashboard['asset_health'] }) {
  return (
    <Card id="dashboard-asset-health" title={t('dashboard.asset_health')}>
      <dl className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {ASSET_STATUSES.map((status) => (
          <div key={status}>
            <dt className="text-sm text-muted-foreground">{t(`assets.status.${status}`)}</dt>
            <dd className="text-2xl font-semibold">{data.by_status[status]}</dd>
          </div>
        ))}
      </dl>
      <h3 className="mt-4 text-sm font-semibold">
        {t('dashboard.at_risk', { count: data.at_risk_total })}
      </h3>
      {data.at_risk_total === 0 ? (
        <p className="mt-1 text-sm text-muted-foreground">{t('dashboard.at_risk_none')}</p>
      ) : (
        <ul className="mt-1 grid gap-1 text-sm">
          {data.at_risk.map((a) => (
            <li key={a.id}>
              <Link to={`/assets/${a.id}`} className="underline">
                {a.code}
              </Link>{' '}
              {a.name} · {t('dashboard.at_risk_counts', { critical: a.critical, high: a.high })}
            </li>
          ))}
        </ul>
      )}
      <p className="mt-2 text-sm text-muted-foreground">{t('dashboard.asset_health_explained')}</p>
    </Card>
  );
}

function Alerts({
  data,
  siteId,
  timeZoneOf,
}: {
  data: Dashboard['alerts'];
  siteId: string;
  timeZoneOf: (siteId: string) => string;
}) {
  return (
    <Card id="dashboard-alerts" title={t('dashboard.alerts')}>
      <dl className="mt-2 grid grid-cols-2 gap-2">
        <div>
          <dt className="text-sm text-muted-foreground">{t('dashboard.alerts_unacknowledged')}</dt>
          <dd className="text-2xl font-semibold">{data.unacknowledged}</dd>
        </div>
        <div>
          <dt className="text-sm text-muted-foreground">{t('dashboard.alerts_active')}</dt>
          <dd className="text-2xl font-semibold">{data.active}</dd>
        </div>
      </dl>
      {data.items.length === 0 ? (
        <p className="mt-2 text-sm text-muted-foreground">{t('dashboard.alerts_none')}</p>
      ) : (
        <ul className="mt-2 grid gap-1 text-sm">
          {data.items.map((a) => (
            <li key={a.id}>
              <Link to={`/assets/${a.asset_id}`} className="underline">
                {a.asset_code}
              </Link>{' '}
              {a.rule_name} · {formatNumber(a.value)} {a.unit} ·{' '}
              {formatInstant(a.fired_at, timeZoneOf(a.site_id))}
              {a.cleared_at === null && ` · ${t('alerts.active')}`}
            </li>
          ))}
        </ul>
      )}
      <p className="mt-2 text-sm">
        <Link to={withSite('/alerts', siteId)} className="underline">
          {t('dashboard.alerts_open_log')}
        </Link>
      </p>
    </Card>
  );
}

export function DashboardPage() {
  const { user } = useSession();
  const [params, setParams] = useSearchParams();
  const sites = useSites();
  const allowed = can(user, 'dashboard.view');
  const siteId = params.get('site_id') ?? '';
  const path = withSite('/dashboard', siteId);
  const dashboard = useQuery({
    queryKey: [...DASHBOARD_KEY, path],
    queryFn: () => api<Dashboard>(path),
    enabled: allowed,
  });

  // Requesters have no dashboard (PRD §13): their start page is their requests (B-72).
  if (!allowed) return <Navigate to="/requests" replace />;

  const activeSites = (sites.data?.items ?? []).filter((s) => s.archived_at === null);
  const zoneOf = (id: string) =>
    (sites.data?.items ?? []).find((s) => s.id === id)?.time_zone ?? 'UTC';
  const data = dashboard.data;

  return (
    <section className="mx-auto max-w-6xl p-4 sm:p-6">
      <h1 className="text-2xl font-semibold">{t('nav.dashboard')}</h1>
      {activeSites.length > 1 && (
        <div className="mt-4 grid max-w-xs gap-2">
          <Label htmlFor="dashboard-site">{t('wo.field.site')}</Label>
          <select
            id="dashboard-site"
            className={SELECT_CLASS}
            value={siteId}
            onChange={(e) => setParams(e.target.value ? { site_id: e.target.value } : {})}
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
      {dashboard.isError && (
        <p role="alert" className="mt-4 text-destructive">
          {t('common.load_error')}
        </p>
      )}
      {dashboard.isPending && <p className="mt-4 text-muted-foreground">{t('common.loading')}</p>}
      {data && (
        <div className="mt-6 grid gap-4 lg:grid-cols-2">
          <OpenWork data={data.open_work} siteId={siteId} />
          <OverduePm data={data.overdue_pm} siteId={siteId} />
          <AssetHealth data={data.asset_health} />
          <Alerts data={data.alerts} siteId={siteId} timeZoneOf={zoneOf} />
        </div>
      )}
    </section>
  );
}
