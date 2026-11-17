// The five report views of /reports (PRD RPT-02–04, AST-05; DECISIONS B-18, B-71, B-73). Each
// reads its API with the page's filters and shows the numbers with their definition.

import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { BACKLOG_AGE_BANDS, type MttrSummary } from '../../../shared/domain/kpi.ts';
import { t } from '../../../shared/i18n/index.ts';
import type { ListResponse } from '../../../shared/schemas/common.ts';
import type {
  AssetHistoryReport,
  BacklogReport,
  MttrGroup,
  MttrReport,
  PmTrendReport,
  WorkloadReport,
} from '../../../shared/schemas/reports.ts';
import { WO_PRIORITIES, woNumber } from '../../../shared/schemas/work-orders.ts';
import { ExportButtons } from '../../admin/ImportExport.tsx';
import { Button } from '../../components/ui/button.tsx';
import { Input, Label } from '../../components/ui/input.tsx';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../components/ui/table.tsx';
import { api } from '../../lib/api.ts';
import { formatDay, formatInstant, formatNumber, formatPercent } from '../../lib/format.ts';
import { describeHistoryEntry } from '../assets/AssetHistory.tsx';
import { BAND_LABEL } from '../dashboard/DashboardPage.tsx';
import { PRIORITY_LABEL, WO_STATUS_LABEL } from '../workorders/common.tsx';

/** Refreshed by work-order and asset events (B-66 `INVALIDATES`). */
export const REPORTS_KEY = ['reports'] as const;

export type Filters = { from: string; to: string; siteId: string };

function query(path: string, params: Record<string, string>): string {
  const search = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== ''));
  const text = search.toString();
  return text ? `${path}?${text}` : path;
}

function periodParams(f: Filters): Record<string, string> {
  return { from: f.from, to: f.to, site_id: f.siteId };
}

function useReport<T>(path: string, enabled = true) {
  return useQuery({
    queryKey: [...REPORTS_KEY, path],
    queryFn: () => api<T>(path),
    enabled,
  });
}

function Status({ isError, isPending }: { isError: boolean; isPending: boolean }) {
  if (isError) {
    return (
      <p role="alert" className="mt-4 text-destructive">
        {t('common.load_error')}
      </p>
    );
  }
  return isPending ? <p className="mt-4 text-muted-foreground">{t('common.loading')}</p> : null;
}

function minutes(value: number | null): string {
  return value === null ? '—' : t('reports.minutes', { value: formatNumber(Math.round(value)) });
}

// --- PM compliance trend ------------------------------------------------------------------

export function PmTrendView({ filters }: { filters: Filters }) {
  const path = query('/reports/pm-compliance-trend', periodParams(filters));
  const report = useReport<PmTrendReport>(path);
  const data = report.data;
  return (
    <>
      <p className="mt-4 max-w-3xl text-sm text-muted-foreground">
        {t('reports.pm_trend_explained', { grace: data?.grace_days ?? 3 })}
      </p>
      <div className="mt-4">
        <ExportButtons path={path} />
      </div>
      <Status isError={report.isError} isPending={report.isPending} />
      {data && (
        <Table className="mt-4">
          <TableHeader>
            <TableRow>
              <TableHead>{t('reports.month')}</TableHead>
              <TableHead>{t('pm.compliance.rate_short')}</TableHead>
              <TableHead className="text-right">{t('pm.compliance.due')}</TableHead>
              <TableHead className="text-right">{t('pm.compliance.on_time')}</TableHead>
              <TableHead className="text-right">{t('pm.compliance.late')}</TableHead>
              <TableHead className="text-right">{t('pm.compliance.open')}</TableHead>
              <TableHead className="text-right">{t('pm.compliance.cancelled')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {[...data.months, { ...data.totals, month: '' }].map((m) => (
              <TableRow key={m.month || 'total'} className={m.month ? '' : 'font-semibold'}>
                <TableCell>{m.month || t('dashboard.total')}</TableCell>
                <TableCell>
                  {m.rate === null ? (
                    '—'
                  ) : (
                    <span className="flex items-center gap-2">
                      <span className="inline-block h-2 w-24 rounded bg-muted" aria-hidden="true">
                        <span
                          className="block h-2 rounded bg-primary"
                          style={{ width: `${Math.round(m.rate * 100)}%` }}
                        />
                      </span>
                      {formatPercent(m.rate)}
                    </span>
                  )}
                </TableCell>
                <TableCell className="text-right">{m.due}</TableCell>
                <TableCell className="text-right">{m.on_time}</TableCell>
                <TableCell className="text-right">{m.late}</TableCell>
                <TableCell className="text-right">{m.open}</TableCell>
                <TableCell className="text-right">{m.cancelled}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </>
  );
}

// --- MTTR ---------------------------------------------------------------------------------

function MttrCells({ s }: { s: MttrSummary }) {
  return (
    <>
      <TableCell className="text-right">{s.count}</TableCell>
      <TableCell className="text-right">{minutes(s.mean_minutes)}</TableCell>
      <TableCell className="text-right">{minutes(s.median_minutes)}</TableCell>
    </>
  );
}

export function MttrView({
  filters,
  group,
  onGroup,
}: {
  filters: Filters;
  group: MttrGroup;
  onGroup: (group: MttrGroup) => void;
}) {
  const path = query('/reports/mttr', { ...periodParams(filters), group });
  const report = useReport<MttrReport>(path);
  const data = report.data;
  return (
    <>
      <p className="mt-4 max-w-3xl text-sm text-muted-foreground">{t('reports.mttr_explained')}</p>
      <div className="mt-4">
        <ExportButtons path={path} pdf />
      </div>
      <fieldset className="mt-4 flex gap-1">
        <legend className="sr-only">{t('reports.group_by')}</legend>
        {(['asset', 'location'] as const).map((g) => (
          <Button
            key={g}
            variant={group === g ? 'default' : 'outline'}
            aria-pressed={group === g}
            onClick={() => onGroup(g)}
          >
            {t(g === 'asset' ? 'reports.by_asset' : 'reports.by_location')}
          </Button>
        ))}
      </fieldset>
      <Status isError={report.isError} isPending={report.isPending} />
      {data && (
        <Table className="mt-4">
          <TableHeader>
            <TableRow>
              <TableHead>{t(group === 'asset' ? 'reports.asset' : 'reports.location')}</TableHead>
              <TableHead className="text-right">{t('reports.repairs')}</TableHead>
              <TableHead className="text-right">{t('reports.mean')}</TableHead>
              <TableHead className="text-right">{t('reports.median')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.rows.map((row) => (
              <TableRow key={row.asset_id ?? 'none'}>
                <TableCell>
                  {row.asset_id ? (
                    <>
                      <Link to={`/assets/${row.asset_id}`} className="underline">
                        {row.asset_code}
                      </Link>{' '}
                      {row.asset_name}
                    </>
                  ) : (
                    t(group === 'asset' ? 'reports.no_asset' : 'reports.no_location')
                  )}
                </TableCell>
                <MttrCells s={row} />
              </TableRow>
            ))}
            <TableRow className="font-semibold">
              <TableCell>{t('dashboard.total')}</TableCell>
              <MttrCells s={data.totals} />
            </TableRow>
          </TableBody>
        </Table>
      )}
    </>
  );
}

// --- Technician workload ------------------------------------------------------------------

export function WorkloadView({ filters }: { filters: Filters }) {
  const path = query('/reports/workload', periodParams(filters));
  const report = useReport<WorkloadReport>(path);
  const data = report.data;
  return (
    <>
      <p className="mt-4 max-w-3xl text-sm text-muted-foreground">
        {t('reports.workload_explained')}
      </p>
      <div className="mt-4">
        <ExportButtons path={path} pdf />
      </div>
      <Status isError={report.isError} isPending={report.isPending} />
      {data && data.rows.length === 0 && (
        <p className="mt-4 text-muted-foreground">{t('reports.no_technicians')}</p>
      )}
      {data && data.rows.length > 0 && (
        <Table className="mt-4">
          <TableHeader>
            <TableRow>
              <TableHead>{t('reports.technician')}</TableHead>
              <TableHead className="text-right">{t('reports.assigned')}</TableHead>
              <TableHead className="text-right">{t('reports.completed')}</TableHead>
              <TableHead className="text-right">{t('reports.labor')}</TableHead>
              <TableHead className="text-right">{t('reports.overdue_open')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.rows.map((row) => (
              <TableRow key={row.user_id}>
                <TableCell>
                  {row.name}
                  {row.disabled && ` (${t('reports.disabled')})`}
                </TableCell>
                <TableCell className="text-right">{row.assigned}</TableCell>
                <TableCell className="text-right">{row.completed}</TableCell>
                <TableCell className="text-right">{minutes(row.labor_minutes)}</TableCell>
                <TableCell className="text-right">{row.overdue_open}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </>
  );
}

// --- Backlog aging ------------------------------------------------------------------------

const BACKLOG_PAGE = 50;

export function BacklogView({ siteId }: { siteId: string }) {
  const [limit, setLimit] = useState(BACKLOG_PAGE);
  const report = useReport<BacklogReport>(
    query('/reports/backlog', { site_id: siteId, limit: String(limit) }),
  );
  const data = report.data;
  return (
    <>
      <p className="mt-4 max-w-3xl text-sm text-muted-foreground">
        {t('dashboard.open_work_explained')}
      </p>
      <div className="mt-4">
        <ExportButtons path={query('/reports/backlog', { site_id: siteId })} />
      </div>
      <Status isError={report.isError} isPending={report.isPending} />
      {data && (
        <>
          <Table className="mt-4">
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
                  <TableCell>{t(PRIORITY_LABEL[p])}</TableCell>
                  {BACKLOG_AGE_BANDS.map((band) => (
                    <TableCell key={band} className="text-right">
                      {data.totals.cells[p][band]}
                    </TableCell>
                  ))}
                  <TableCell className="text-right font-medium">
                    {data.totals.by_priority[p]}
                  </TableCell>
                </TableRow>
              ))}
              <TableRow className="font-semibold">
                <TableCell>{t('dashboard.total')}</TableCell>
                {BACKLOG_AGE_BANDS.map((band) => (
                  <TableCell key={band} className="text-right">
                    {data.totals.by_band[band]}
                  </TableCell>
                ))}
                <TableCell className="text-right">{data.totals.total}</TableCell>
              </TableRow>
            </TableBody>
          </Table>
          {data.sites.length > 1 && (
            <section className="mt-6" aria-labelledby="backlog-by-site">
              <h2 id="backlog-by-site" className="text-base font-semibold">
                {t('pm.compliance.by_site')}
              </h2>
              <Table className="mt-2">
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('wo.field.site')}</TableHead>
                    {BACKLOG_AGE_BANDS.map((band) => (
                      <TableHead key={band} className="text-right">
                        {t(BAND_LABEL[band])}
                      </TableHead>
                    ))}
                    <TableHead className="text-right">{t('dashboard.total')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.sites.map((s) => (
                    <TableRow key={s.site_id}>
                      <TableCell>{s.site_code}</TableCell>
                      {BACKLOG_AGE_BANDS.map((band) => (
                        <TableCell key={band} className="text-right">
                          {s.by_band[band]}
                        </TableCell>
                      ))}
                      <TableCell className="text-right">{s.total}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </section>
          )}
          <section className="mt-6" aria-labelledby="backlog-oldest">
            <h2 id="backlog-oldest" className="text-base font-semibold">
              {t('reports.oldest_first')}
            </h2>
            <Table className="mt-2">
              <TableHeader>
                <TableRow>
                  <TableHead>{t('wo.field.title')}</TableHead>
                  <TableHead>{t('wo.field.site')}</TableHead>
                  <TableHead>{t('wo.field.priority')}</TableHead>
                  <TableHead>{t('wo.field.status')}</TableHead>
                  <TableHead>{t('wo.field.assignee')}</TableHead>
                  <TableHead>{t('reports.created')}</TableHead>
                  <TableHead>{t('reports.age')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.items.map((wo) => (
                  <TableRow key={wo.id}>
                    <TableCell>
                      <Link to={`/work-orders/${wo.id}`} className="underline">
                        {woNumber(wo.number)}
                      </Link>{' '}
                      {wo.title}
                    </TableCell>
                    <TableCell>{wo.site_code}</TableCell>
                    <TableCell>{t(PRIORITY_LABEL[wo.priority])}</TableCell>
                    <TableCell>{t(WO_STATUS_LABEL[wo.status])}</TableCell>
                    <TableCell>{wo.assignee_name ?? '—'}</TableCell>
                    <TableCell>{formatDay(wo.created_on)}</TableCell>
                    <TableCell>{t(BAND_LABEL[wo.band])}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {data.items.length < data.items_total && limit < 200 && (
              <Button
                variant="outline"
                className="mt-3"
                onClick={() => setLimit(Math.min(200, limit + BACKLOG_PAGE))}
              >
                {t('reports.show_more')}
              </Button>
            )}
          </section>
        </>
      )}
    </>
  );
}

// --- Asset history ------------------------------------------------------------------------

type AssetChoice = { id: string; code: string; name: string };

function AssetSearch({ siteId, onPick }: { siteId: string; onPick: (id: string) => void }) {
  const [search, setSearch] = useState('');
  const path = query('/assets', { q: search, site_id: siteId, limit: '10' });
  const found = useQuery({
    queryKey: ['assets', 'report-search', path],
    queryFn: () => api<ListResponse<AssetChoice>>(path),
    enabled: search.trim().length >= 2,
  });
  return (
    <div className="mt-4 grid max-w-md gap-2">
      <Label htmlFor="report-asset-search">{t('reports.find_asset')}</Label>
      <Input
        id="report-asset-search"
        type="search"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      {(found.data?.items ?? []).length > 0 && (
        <ul className="grid gap-1">
          {found.data?.items.map((a) => (
            <li key={a.id}>
              <Button variant="ghost" className="h-auto px-2 py-1" onClick={() => onPick(a.id)}>
                {a.code} {a.name}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function AssetHistoryView({
  filters,
  assetId,
  includeChildren,
  onChange,
}: {
  filters: Filters;
  assetId: string;
  includeChildren: boolean;
  onChange: (changes: Record<string, string>) => void;
}) {
  const [limit, setLimit] = useState(BACKLOG_PAGE);
  const path = query('/reports/asset-history', {
    asset_id: assetId,
    include_children: includeChildren ? 'true' : '',
    from: filters.from,
    to: filters.to,
    limit: String(limit),
  });
  const report = useReport<AssetHistoryReport>(path, assetId !== '');
  const data = report.data;
  return (
    <>
      <p className="mt-4 max-w-3xl text-sm text-muted-foreground">
        {t('reports.asset_history_explained')}
      </p>
      <AssetSearch siteId={filters.siteId} onPick={(id) => onChange({ asset_id: id })} />
      {assetId !== '' && (
        <>
          <label className="mt-4 flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={includeChildren}
              onChange={(e) => onChange({ children: e.target.checked ? 'true' : '' })}
            />
            {t('reports.include_children')}
          </label>
          <div className="mt-4">
            <ExportButtons
              path={query('/reports/asset-history', {
                asset_id: assetId,
                include_children: includeChildren ? 'true' : '',
                from: filters.from,
                to: filters.to,
              })}
              pdf
            />
          </div>
          <Status isError={report.isError} isPending={report.isPending} />
        </>
      )}
      {data && (
        <section className="mt-4" aria-labelledby="asset-history-title">
          <h2 id="asset-history-title" className="text-lg font-semibold">
            {data.asset.code} {data.asset.name}
          </h2>
          <p className="text-sm text-muted-foreground">
            {t('reports.asset_history_count', { count: data.total })} ·{' '}
            {t('reports.assets_covered', { count: data.assets })}
          </p>
          {data.items.length === 0 ? (
            <p className="mt-2 text-muted-foreground">{t('assets.history_empty')}</p>
          ) : (
            <ol className="mt-3 grid gap-3">
              {data.items.map((e) => (
                <li key={`${e.type}-${e.id}`} className="border-l-2 pl-3">
                  <p className="text-sm text-muted-foreground">
                    {formatInstant(e.occurred_at, data.asset.time_zone)} ·{' '}
                    {e.actor_name ?? t('assets.history.system')}
                    {data.include_children && ` · ${e.asset_code}`}
                  </p>
                  <p>
                    {e.wo_id && e.wo_number !== null && (
                      <>
                        <Link to={`/work-orders/${e.wo_id}`} className="underline">
                          {woNumber(e.wo_number)}
                        </Link>{' '}
                        {e.wo_title}:{' '}
                      </>
                    )}
                    {describeHistoryEntry(e)}
                  </p>
                  {e.note && <p className="whitespace-pre-wrap text-sm">{e.note}</p>}
                </li>
              ))}
            </ol>
          )}
          {data.items.length < data.total && limit < 200 && (
            <Button
              variant="outline"
              className="mt-3"
              onClick={() => setLimit(Math.min(200, limit + BACKLOG_PAGE))}
            >
              {t('reports.show_more')}
            </Button>
          )}
        </section>
      )}
    </>
  );
}
