// /work-orders: the backlog with its filters and exports, and the week calendar of a site by
// planned start (PRD PM-05, WO-02, WO-11; DECISIONS B-03, B-10, B-46).

import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { can } from '../../../shared/domain/permissions.ts';
import { t } from '../../../shared/i18n/index.ts';
import type { ListResponse } from '../../../shared/schemas/common.ts';
import {
  WO_OPEN_STATUSES,
  WO_PRIORITIES,
  WO_STATUSES,
  type WorkOrderListItem,
  woNumber,
} from '../../../shared/schemas/work-orders.ts';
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
import { filterTabPanel, Tabs, TabsList, TabsTrigger } from '../../components/ui/tabs.tsx';
import { api } from '../../lib/api.ts';
import { addDays, isDay, mondayOf, todayIn } from '../../lib/calendar.ts';
import { formatDay } from '../../lib/format.ts';
import { useSession } from '../../session.tsx';
import { SELECT_CLASS, useSites } from '../assets/common.tsx';
import { categoryLabel, useWorkCategories } from '../requests/common.tsx';
import { PRIORITY_LABEL, WO_KEY, WO_STATUS_LABEL, WoStatusBadge } from './common.tsx';
import { WorkOrderFormDialog } from './WorkOrderFormDialog.tsx';

export function WorkOrdersPage() {
  const { user } = useSession();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [creating, setCreating] = useState(false);
  const view = params.get('view') === 'calendar' ? 'calendar' : 'list';
  const sites = useSites();
  const siteList = (sites.data?.items ?? []).filter((s) => s.archived_at === null);

  function update(changes: Record<string, string>) {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(changes)) {
      if (value === '') next.delete(key);
      else next.set(key, value);
    }
    setParams(next);
  }

  return (
    <section className="mx-auto max-w-6xl p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold">{t('wo.title')}</h1>
        {can(user, 'work_orders.create') && (
          <Button onClick={() => setCreating(true)}>{t('wo.new')}</Button>
        )}
      </div>
      <Tabs
        className="mt-4"
        value={view}
        onValueChange={(value) => update({ view: value === 'list' ? '' : value })}
      >
        <TabsList aria-label={t('wo.view')}>
          <TabsTrigger value="list" {...VIEW_PANEL.triggers}>
            {t('wo.view.list')}
          </TabsTrigger>
          <TabsTrigger value="calendar" {...VIEW_PANEL.triggers}>
            {t('wo.view.calendar')}
          </TabsTrigger>
        </TabsList>
      </Tabs>
      <div {...VIEW_PANEL.panel}>
        {view === 'list' ? (
          <Backlog params={params} update={update} sites={siteList} />
        ) : (
          <WeekCalendar params={params} update={update} sites={siteList} />
        )}
      </div>
      {creating && (
        <WorkOrderFormDialog
          workOrder={null}
          onClose={() => setCreating(false)}
          onCreated={(wo) => navigate(`/work-orders/${wo.id}`)}
        />
      )}
    </section>
  );
}

const VIEW_PANEL = filterTabPanel('work-orders-view');

type Site = { id: string; code: string; name: string; time_zone: string };

function Backlog({
  params,
  update,
  sites,
}: {
  params: URLSearchParams;
  update: (changes: Record<string, string>) => void;
  sites: Site[];
}) {
  const categories = useWorkCategories();
  // `status`: `backlog` (default: not finished), one status, or `all`.
  const status = params.get('status') ?? 'backlog';
  const query = new URLSearchParams();
  for (const key of ['site_id', 'priority', 'assignee_id', 'category_id', 'q']) {
    const value = params.get(key);
    if (value) query.set(key, value);
  }
  if (status === 'backlog') query.set('status', WO_OPEN_STATUSES.join(','));
  else if (status !== 'all') query.set('status', status);
  const path = `/work-orders?${query.toString()}`;
  const list = useQuery({
    queryKey: [...WO_KEY, 'list', path],
    queryFn: () => api<ListResponse<WorkOrderListItem>>(`${path}&limit=200`),
  });
  const activeCategories = (categories.data?.items ?? []).filter((c) => c.archived_at === null);

  return (
    <>
      <div className="mt-4 grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {sites.length > 1 && (
          <Filter label={t('wo.field.site')} id="wo-filter-site">
            <select
              id="wo-filter-site"
              className={SELECT_CLASS}
              value={params.get('site_id') ?? ''}
              onChange={(e) => update({ site_id: e.target.value })}
            >
              <option value="">{t('wo.filter.any')}</option>
              {sites.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.code}
                </option>
              ))}
            </select>
          </Filter>
        )}
        <Filter label={t('wo.field.status')} id="wo-filter-status">
          <select
            id="wo-filter-status"
            className={SELECT_CLASS}
            value={status}
            onChange={(e) => update({ status: e.target.value === 'backlog' ? '' : e.target.value })}
          >
            <option value="backlog">{t('wo.filter.backlog')}</option>
            {WO_STATUSES.map((s) => (
              <option key={s} value={s}>
                {t(WO_STATUS_LABEL[s])}
              </option>
            ))}
            <option value="all">{t('wo.filter.all')}</option>
          </select>
        </Filter>
        <Filter label={t('wo.field.priority')} id="wo-filter-priority">
          <select
            id="wo-filter-priority"
            className={SELECT_CLASS}
            value={params.get('priority') ?? ''}
            onChange={(e) => update({ priority: e.target.value })}
          >
            <option value="">{t('wo.filter.any')}</option>
            {WO_PRIORITIES.map((p) => (
              <option key={p} value={p}>
                {t(PRIORITY_LABEL[p])}
              </option>
            ))}
          </select>
        </Filter>
        <Filter label={t('wo.field.assignee')} id="wo-filter-assignee">
          <select
            id="wo-filter-assignee"
            className={SELECT_CLASS}
            value={params.get('assignee_id') ?? ''}
            onChange={(e) => update({ assignee_id: e.target.value })}
          >
            <option value="">{t('wo.filter.anyone')}</option>
            <option value="me">{t('wo.filter.me')}</option>
            <option value="none">{t('wo.filter.nobody')}</option>
          </select>
        </Filter>
        {activeCategories.length > 0 && (
          <Filter label={t('wo.field.category')} id="wo-filter-category">
            <select
              id="wo-filter-category"
              className={SELECT_CLASS}
              value={params.get('category_id') ?? ''}
              onChange={(e) => update({ category_id: e.target.value })}
            >
              <option value="">{t('wo.filter.any')}</option>
              {activeCategories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
          </Filter>
        )}
        <Filter label={t('wo.filter.search')} id="wo-filter-q">
          <Input
            id="wo-filter-q"
            type="search"
            defaultValue={params.get('q') ?? ''}
            onChange={(e) => update({ q: e.target.value.trim() })}
          />
        </Filter>
      </div>
      <div className="mt-4 flex justify-end">
        <ExportButtons path={path} pdf />
      </div>

      {list.isPending ? (
        <p className="mt-4 text-muted-foreground">{t('common.loading')}</p>
      ) : list.isError ? (
        <p role="alert" className="mt-4 text-destructive">
          {t('common.load_error')}
        </p>
      ) : list.data.items.length === 0 ? (
        <p className="mt-4 text-muted-foreground">{t('wo.empty')}</p>
      ) : (
        <Table className="mt-4">
          <TableHeader>
            <TableRow>
              <TableHead>{t('wo.field.number')}</TableHead>
              <TableHead>{t('wo.field.title')}</TableHead>
              <TableHead>{t('wo.field.asset')}</TableHead>
              <TableHead>{t('wo.field.priority')}</TableHead>
              <TableHead>{t('wo.field.status')}</TableHead>
              <TableHead>{t('wo.field.assignee')}</TableHead>
              <TableHead>{t('wo.field.category')}</TableHead>
              <TableHead>{t('wo.field.planned')}</TableHead>
              <TableHead>{t('wo.field.due')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.data.items.map((wo) => (
              <TableRow key={wo.id}>
                <TableCell className="font-medium whitespace-nowrap">
                  <Link to={`/work-orders/${wo.id}`} className="underline-offset-4 hover:underline">
                    {woNumber(wo.number)}
                  </Link>
                </TableCell>
                <TableCell className="max-w-xs truncate">{wo.title}</TableCell>
                <TableCell>{wo.asset_code ?? '—'}</TableCell>
                <TableCell>{t(PRIORITY_LABEL[wo.priority])}</TableCell>
                <TableCell>
                  <WoStatusBadge status={wo.status} holdReason={wo.hold_reason} />
                </TableCell>
                <TableCell>{wo.assignee_name ?? t('wo.unassigned')}</TableCell>
                <TableCell>{categoryLabel(categories.data?.items, wo.category_id)}</TableCell>
                <TableCell className="whitespace-nowrap">
                  {wo.planned_start_on ? formatDay(wo.planned_start_on) : '—'}
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  {wo.due_on ? formatDay(wo.due_on) : '—'}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </>
  );
}

function Filter({ label, id, children }: { label: string; id: string; children: ReactNode }) {
  return (
    <div className="grid gap-1">
      <Label htmlFor={id} className="text-sm">
        {label}
      </Label>
      {children}
    </div>
  );
}

/** The week of one site, Monday to Sunday, by planned start (B-03). */
function WeekCalendar({
  params,
  update,
  sites,
}: {
  params: URLSearchParams;
  update: (changes: Record<string, string>) => void;
  sites: Site[];
}) {
  const siteId = params.get('site_id') ?? (sites.length === 1 ? (sites[0]?.id ?? '') : '');
  const site = sites.find((s) => s.id === siteId);
  const today = todayIn(site?.time_zone ?? 'UTC');
  const requested = params.get('week');
  const monday = mondayOf(isDay(requested) ? requested : today);
  const sunday = addDays(monday, 6);
  const week = useQuery({
    queryKey: [...WO_KEY, 'week', siteId, monday],
    queryFn: () =>
      api<ListResponse<WorkOrderListItem>>(
        `/work-orders?site_id=${siteId}&planned_from=${monday}&planned_to=${sunday}&sort=planned_start_on&limit=500`,
      ),
    enabled: siteId !== '',
  });
  const days = Array.from({ length: 7 }, (_, i) => addDays(monday, i));

  return (
    <div className="mt-4">
      <div className="flex flex-wrap items-end gap-3">
        {sites.length > 1 && (
          <Filter label={t('wo.field.site')} id="wo-week-site">
            <select
              id="wo-week-site"
              className={SELECT_CLASS}
              value={siteId}
              onChange={(e) => update({ site_id: e.target.value })}
            >
              <option value="">—</option>
              {sites.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.code} · {s.name}
                </option>
              ))}
            </select>
          </Filter>
        )}
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => update({ week: addDays(monday, -7) })}>
            {t('wo.calendar.previous')}
          </Button>
          <Button variant="outline" onClick={() => update({ week: '' })}>
            {t('wo.calendar.this_week')}
          </Button>
          <Button variant="outline" onClick={() => update({ week: addDays(monday, 7) })}>
            {t('wo.calendar.next')}
          </Button>
        </div>
      </div>
      <h2 className="mt-4 text-lg font-semibold">
        {t('wo.calendar.week_of', { date: formatDay(monday) })}
      </h2>
      {siteId === '' ? (
        <p className="mt-4 text-muted-foreground">{t('wo.calendar.choose_site')}</p>
      ) : week.isError ? (
        <p role="alert" className="mt-4 text-destructive">
          {t('common.load_error')}
        </p>
      ) : (
        <ol className="mt-4 grid gap-3 md:grid-cols-7">
          {days.map((day) => {
            const planned = (week.data?.items ?? []).filter((wo) => wo.planned_start_on === day);
            return (
              <li
                key={day}
                className={`rounded-lg border p-2 ${day === today ? 'border-primary' : ''}`}
              >
                <h3 className="text-sm font-medium">{formatDay(day)}</h3>
                {planned.length === 0 ? (
                  <p className="mt-2 text-xs text-muted-foreground">{t('wo.calendar.nothing')}</p>
                ) : (
                  <ul className="mt-2 grid gap-2">
                    {planned.map((wo) => (
                      <li key={wo.id}>
                        <Link
                          to={`/work-orders/${wo.id}`}
                          className="block rounded-md border p-2 text-sm hover:bg-accent"
                        >
                          <span className="font-medium">{woNumber(wo.number)}</span>
                          <span className="block truncate">{wo.title}</span>
                          <span className="mt-1 flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
                            <WoStatusBadge status={wo.status} holdReason={wo.hold_reason} />
                            {wo.assignee_name ?? t('wo.unassigned')}
                          </span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
