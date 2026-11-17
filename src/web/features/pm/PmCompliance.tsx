// Preventive maintenance › Compliance (PRD PM-04, DECISIONS B-18, B-60): for a period and site,
// PM work due, completed on time, late, still open and cancelled, the rate and how it is
// computed, per site, and the work orders behind each number. Admins and Managers.

import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import type { PmComplianceStatus } from '../../../shared/domain/kpi.ts';
import { daysInMonth } from '../../../shared/domain/pm.ts';
import { type MessageKey, t } from '../../../shared/i18n/index.ts';
import type { ListResponse } from '../../../shared/schemas/common.ts';
import type { PmComplianceItem, PmComplianceReport } from '../../../shared/schemas/pm.ts';
import { woNumber } from '../../../shared/schemas/work-orders.ts';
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
import { todayIn } from '../../lib/calendar.ts';
import { formatDay, formatPercent } from '../../lib/format.ts';
import { PM_KEY } from './common.tsx';

const LIST_LIMIT = 200;

export const COMPLIANCE_LABEL: Record<PmComplianceStatus, MessageKey> = {
  on_time: 'pm.compliance.on_time',
  late: 'pm.compliance.late',
  open: 'pm.compliance.open',
  cancelled: 'pm.compliance.cancelled',
};

/** The previous calendar month of `today` (`YYYY-MM-DD`): the default period (B-60). */
export function previousMonth(today: string): { from: string; to: string } {
  const [y = 1970, m = 1] = today.split('-').map(Number);
  const year = m === 1 ? y - 1 : y;
  const month = m === 1 ? 12 : m - 1;
  const mm = String(month).padStart(2, '0');
  return {
    from: `${year}-${mm}-01`,
    to: `${year}-${mm}-${String(daysInMonth(year, month)).padStart(2, '0')}`,
  };
}

function Count({
  label,
  value,
  selected,
  onSelect,
}: {
  label: string;
  value: number;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <Button
      type="button"
      variant={selected ? 'default' : 'outline'}
      aria-pressed={selected}
      className="h-auto flex-col items-start px-4 py-2"
      onClick={onSelect}
    >
      <span className="text-2xl font-semibold">{value}</span>
      <span className="text-sm">{label}</span>
    </Button>
  );
}

export function PmCompliance({ siteId, timeZone }: { siteId: string; timeZone: string }) {
  const [period, setPeriod] = useState(() => previousMonth(todayIn(timeZone)));
  const [population, setPopulation] = useState<PmComplianceStatus | ''>('');
  const valid = period.from !== '' && period.to !== '' && period.from <= period.to;

  const params = new URLSearchParams({ from: period.from, to: period.to });
  if (siteId) params.set('site_id', siteId);
  const reportPath = `/pm-compliance?${params.toString()}`;
  const listParams = new URLSearchParams(params);
  if (population) listParams.set('compliance', population);
  const listPath = `/pm-compliance/work-orders?${listParams.toString()}`;

  const report = useQuery({
    queryKey: [...PM_KEY, 'compliance', reportPath],
    queryFn: () => api<PmComplianceReport>(reportPath),
    enabled: valid,
  });
  const list = useQuery({
    queryKey: [...PM_KEY, 'compliance', listPath],
    queryFn: () => api<ListResponse<PmComplianceItem>>(`${listPath}&limit=${LIST_LIMIT}`),
    enabled: valid,
  });
  const totals = report.data?.totals;
  const toggle = (p: PmComplianceStatus) => setPopulation(population === p ? '' : p);

  return (
    <>
      <div className="mt-4 flex flex-wrap items-end gap-4">
        <div className="grid gap-2">
          <Label htmlFor="pm-compliance-from">{t('pm.compliance.from')}</Label>
          <Input
            id="pm-compliance-from"
            type="date"
            value={period.from}
            onChange={(e) => setPeriod({ ...period, from: e.target.value })}
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="pm-compliance-to">{t('pm.compliance.to')}</Label>
          <Input
            id="pm-compliance-to"
            type="date"
            value={period.to}
            onChange={(e) => setPeriod({ ...period, to: e.target.value })}
          />
        </div>
      </div>
      {!valid && (
        <p role="alert" className="mt-4 text-sm text-destructive">
          {t('pm.compliance.invalid_period')}
        </p>
      )}
      {report.isError && (
        <p role="alert" className="mt-4 text-destructive">
          {t('common.load_error')}
        </p>
      )}
      {valid && report.isPending && (
        <p className="mt-4 text-muted-foreground">{t('common.loading')}</p>
      )}
      {report.data && totals && (
        <>
          <section className="mt-6" aria-labelledby="pm-compliance-rate">
            <h2 id="pm-compliance-rate" className="text-lg font-semibold">
              {totals.rate === null
                ? t('pm.compliance.no_rate')
                : t('pm.compliance.rate', { rate: formatPercent(totals.rate) })}
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              {t('pm.compliance.explained', {
                on_time: totals.on_time,
                due: totals.due,
                grace: report.data.grace_days,
              })}
            </p>
            <div className="mt-4 flex flex-wrap gap-2">
              <Count
                label={t('pm.compliance.due')}
                value={totals.due}
                selected={population === ''}
                onSelect={() => setPopulation('')}
              />
              {(['on_time', 'late', 'open', 'cancelled'] as const).map((p) => (
                <Count
                  key={p}
                  label={t(COMPLIANCE_LABEL[p])}
                  value={totals[p]}
                  selected={population === p}
                  onSelect={() => toggle(p)}
                />
              ))}
            </div>
            <p className="mt-2 text-sm text-muted-foreground">{t('pm.compliance.populations')}</p>
            <div className="mt-4">
              <ExportButtons path={reportPath} pdf />
            </div>
          </section>

          {report.data.sites.length > 1 && (
            <section className="mt-6" aria-labelledby="pm-compliance-sites">
              <h2 id="pm-compliance-sites" className="text-base font-semibold">
                {t('pm.compliance.by_site')}
              </h2>
              <Table className="mt-2">
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('wo.field.site')}</TableHead>
                    <TableHead>{t('pm.compliance.rate_short')}</TableHead>
                    <TableHead>{t('pm.compliance.due')}</TableHead>
                    <TableHead>{t('pm.compliance.on_time')}</TableHead>
                    <TableHead>{t('pm.compliance.late')}</TableHead>
                    <TableHead>{t('pm.compliance.open')}</TableHead>
                    <TableHead>{t('pm.compliance.cancelled')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {report.data.sites.map((s) => (
                    <TableRow key={s.site_id}>
                      <TableCell className="font-medium">{s.site_code}</TableCell>
                      <TableCell>{s.rate === null ? '—' : formatPercent(s.rate)}</TableCell>
                      <TableCell>{s.due}</TableCell>
                      <TableCell>{s.on_time}</TableCell>
                      <TableCell>{s.late}</TableCell>
                      <TableCell>{s.open}</TableCell>
                      <TableCell>{s.cancelled}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </section>
          )}

          <section className="mt-6" aria-labelledby="pm-compliance-list">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="pm-compliance-list" className="text-base font-semibold">
                {population
                  ? t('pm.compliance.list_of', { population: t(COMPLIANCE_LABEL[population]) })
                  : t('pm.compliance.list')}
              </h2>
              <ExportButtons path={listPath} />
            </div>
            {list.data && list.data.items.length === 0 && (
              <p className="mt-2 text-muted-foreground">{t('pm.compliance.empty')}</p>
            )}
            {list.data && list.data.total > list.data.items.length && (
              <p className="mt-2 text-sm text-muted-foreground">
                {t('pm.compliance.shown', {
                  shown: list.data.items.length,
                  total: list.data.total,
                })}
              </p>
            )}
            {list.data && list.data.items.length > 0 && (
              <Table className="mt-2">
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('pm.compliance.number')}</TableHead>
                    <TableHead>{t('pm.asset')}</TableHead>
                    <TableHead>{t('pm.compliance.title')}</TableHead>
                    <TableHead>{t('pm.compliance.due_on')}</TableHead>
                    <TableHead>{t('pm.compliance.deadline')}</TableHead>
                    <TableHead>{t('pm.compliance.completed_on')}</TableHead>
                    <TableHead>{t('pm.compliance.population')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {list.data.items.map((i) => (
                    <TableRow key={i.wo_id}>
                      <TableCell>
                        <Link to={`/work-orders/${i.wo_id}`} className="underline">
                          {woNumber(i.number)}
                        </Link>
                      </TableCell>
                      <TableCell>{i.asset_code ?? '—'}</TableCell>
                      <TableCell>{i.title}</TableCell>
                      <TableCell className="whitespace-nowrap">{formatDay(i.due_on)}</TableCell>
                      <TableCell className="whitespace-nowrap">
                        {formatDay(i.deadline_on)}
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        {i.completed_on ? formatDay(i.completed_on) : '—'}
                      </TableCell>
                      <TableCell>{t(COMPLIANCE_LABEL[i.compliance])}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </section>
        </>
      )}
    </>
  );
}
