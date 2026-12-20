// /alerts: the alert log (PRD IOT-06; DECISIONS B-98). Staff of a site see its alerts, newest
// first: not yet acknowledged (default), still active, or all, optionally for one site; each
// can be acknowledged here, and only here. Alert notifications open this page.

import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { t } from '../../../shared/i18n/index.ts';
import type { ListResponse } from '../../../shared/schemas/common.ts';
import { ALERT_VIEWS, type Alert, type AlertView } from '../../../shared/schemas/rules.ts';
import { woNumber } from '../../../shared/schemas/work-orders.ts';
import { saveErrorMessage } from '../../admin/errors.ts';
import { ExportButtons } from '../../admin/ImportExport.tsx';
import { Button } from '../../components/ui/button.tsx';
import { Label } from '../../components/ui/input.tsx';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../components/ui/table.tsx';
import { filterTabPanel, Tabs, TabsList, TabsTrigger } from '../../components/ui/tabs.tsx';
import { api } from '../../lib/api.ts';
import { formatInstant, formatNumber } from '../../lib/format.ts';
import { SELECT_CLASS, useSites } from '../assets/common.tsx';
import { OPERATOR_SIGN } from '../sensors/SensorRules.tsx';

/** Every alert query starts with this key; live `alert.changed` refreshes it. */
export const ALERTS_KEY = ['alerts'] as const;

const PAGE = 50;

const VIEW_LABEL = {
  unacknowledged: 'alerts.view.unacknowledged',
  active: 'alerts.view.active',
  all: 'alerts.view.all',
} as const;

/** "> 8.5 mm/s": the rule's condition now. */
export function alertCondition(a: Pick<Alert, 'operator' | 'threshold' | 'unit'>): string {
  return t('rules.condition', {
    operator: OPERATOR_SIGN[a.operator],
    threshold: formatNumber(a.threshold),
    unit: a.unit,
  });
}

export function AlertsPage() {
  const [params, setParams] = useSearchParams();
  const view = (ALERT_VIEWS as readonly string[]).includes(params.get('view') ?? '')
    ? (params.get('view') as AlertView)
    : 'unacknowledged';
  const siteId = params.get('site_id') ?? '';
  const sites = useSites();
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);

  const filters = `view=${view}${siteId ? `&site_id=${siteId}` : ''}`;
  const list = useInfiniteQuery({
    queryKey: [...ALERTS_KEY, 'log', view, siteId],
    queryFn: ({ pageParam }) =>
      api<ListResponse<Alert>>(`/alerts?${filters}&limit=${PAGE}&offset=${pageParam}`),
    initialPageParam: 0,
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce((n, p) => n + p.items.length, 0);
      return loaded < last.total ? loaded : undefined;
    },
  });
  const acknowledge = useMutation({
    mutationFn: (id: string) => api<Alert>(`/alerts/${id}/acknowledge`, { method: 'POST' }),
    onSuccess: () => {
      setError(null);
      void queryClient.invalidateQueries({ queryKey: ALERTS_KEY });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    },
    onError: (err) => setError(saveErrorMessage(err, t('common.error.generic'))),
  });

  function show(next: { view?: AlertView; site_id?: string }) {
    const values: Record<string, string> = { view: next.view ?? view };
    const site = next.site_id ?? siteId;
    if (site) values.site_id = site;
    setParams(values);
  }

  const siteList = sites.data?.items ?? [];
  const activeSites = siteList.filter((s) => s.archived_at === null);
  const zoneOf = (id: string) => siteList.find((s) => s.id === id)?.time_zone ?? 'UTC';
  const alerts = list.data?.pages.flatMap((p) => p.items) ?? [];
  const total = list.data?.pages[0]?.total ?? 0;

  return (
    <section className="mx-auto max-w-6xl p-4 sm:p-6">
      <h1 className="text-2xl font-semibold">{t('nav.alerts')}</h1>
      <p className="mt-1 text-sm text-muted-foreground">{t('alerts.intro')}</p>

      <div className="mt-4 flex flex-wrap items-end justify-between gap-4">
        <Tabs value={view} onValueChange={(value) => show({ view: value as AlertView })}>
          <TabsList aria-label={t('alerts.view')}>
            {ALERT_VIEWS.map((v) => (
              <TabsTrigger key={v} value={v} {...LIST_PANEL.triggers}>
                {t(VIEW_LABEL[v])}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        {activeSites.length > 1 && (
          <div className="grid max-w-xs gap-2">
            <Label htmlFor="alerts-site">{t('wo.field.site')}</Label>
            <select
              id="alerts-site"
              className={SELECT_CLASS}
              value={siteId}
              onChange={(e) => show({ site_id: e.target.value })}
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

      <div className="mt-4">
        <ExportButtons path={`/alerts?${filters}`} />
      </div>

      {error && (
        <p role="alert" className="mt-4 text-sm text-destructive">
          {error}
        </p>
      )}

      <div {...LIST_PANEL.panel}>
        {list.isPending ? (
          <p className="mt-4 text-muted-foreground">{t('common.loading')}</p>
        ) : list.isError ? (
          <p role="alert" className="mt-4 text-destructive">
            {t('common.load_error')}
          </p>
        ) : alerts.length === 0 ? (
          <p className="mt-4 text-muted-foreground">{t(`alerts.empty.${view}`)}</p>
        ) : (
          <>
            <p className="mt-4 text-sm text-muted-foreground">
              {t('alerts.count', { count: total })}
            </p>
            <Table className="mt-2">
              <TableHeader>
                <TableRow>
                  <TableHead>{t('alerts.fired')}</TableHead>
                  <TableHead>{t('alerts.asset')}</TableHead>
                  <TableHead>{t('alerts.rule')}</TableHead>
                  <TableHead>{t('alerts.value')}</TableHead>
                  <TableHead>{t('alerts.cleared')}</TableHead>
                  <TableHead>{t('alerts.work_order')}</TableHead>
                  <TableHead>{t('alerts.acknowledged')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {alerts.map((a) => {
                  const zone = zoneOf(a.site_id);
                  return (
                    <TableRow key={a.id}>
                      <TableCell className="whitespace-nowrap">
                        {formatInstant(a.fired_at, zone)}
                      </TableCell>
                      <TableCell>
                        <Link
                          to={`/assets/${a.asset_id}`}
                          className="font-medium underline-offset-4 hover:underline"
                        >
                          {a.asset_code}
                        </Link>{' '}
                        <span className="text-muted-foreground">{a.asset_name}</span>
                      </TableCell>
                      <TableCell>
                        <span className="font-medium">{a.rule_name}</span>
                        <span className="block text-sm text-muted-foreground">
                          {a.sensor_key} {alertCondition(a)}
                        </span>
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        {formatNumber(a.value)} {a.unit}
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        {a.cleared_at ? (
                          formatInstant(a.cleared_at, zone)
                        ) : (
                          <span className="rounded border border-destructive px-1.5 text-xs text-destructive">
                            {t('alerts.active')}
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        {a.wo_id && a.wo_number !== null ? (
                          <Link
                            to={`/work-orders/${a.wo_id}`}
                            className="underline-offset-4 hover:underline"
                          >
                            {woNumber(a.wo_number)}
                          </Link>
                        ) : (
                          '—'
                        )}
                      </TableCell>
                      <TableCell>
                        {a.acknowledged_at ? (
                          <span className="text-sm">
                            {a.acknowledged_by_name}
                            <span className="block text-muted-foreground">
                              {formatInstant(a.acknowledged_at, zone)}
                            </span>
                          </span>
                        ) : (
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={acknowledge.isPending}
                            onClick={() => acknowledge.mutate(a.id)}
                            aria-label={t('alerts.acknowledge_label', {
                              rule: a.rule_name,
                              asset: a.asset_code,
                            })}
                          >
                            {t('alerts.acknowledge')}
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
            {list.hasNextPage && (
              <Button
                className="mt-4"
                variant="outline"
                disabled={list.isFetchingNextPage}
                onClick={() => void list.fetchNextPage()}
              >
                {t('alerts.load_more')}
              </Button>
            )}
          </>
        )}
      </div>
    </section>
  );
}

const LIST_PANEL = filterTabPanel('alerts-list');
