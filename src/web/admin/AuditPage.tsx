// Admin › Audit log (PRD IAM-06, WO-10): newest first, filters by action, site, dates, record
// and person, CSV export. Admin sees everything, Manager their own sites (B-24); the server
// enforces both. Times are shown in the viewer's own time zone (B-24).

import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { can } from '../../shared/domain/permissions.ts';
import { t } from '../../shared/i18n/index.ts';
import type { AuditEventItem } from '../../shared/schemas/audit.ts';
import type { ListResponse } from '../../shared/schemas/common.ts';
import type { Site } from '../../shared/schemas/sites.ts';
import { Button } from '../components/ui/button.tsx';
import { Input, Label } from '../components/ui/input.tsx';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../components/ui/table.tsx';
import { api } from '../lib/api.ts';
import { useSession } from '../session.tsx';

const PAGE_SIZE = 50;

/** Actions written today, for the action filter's suggestions. */
const KNOWN_ACTIONS = [
  'auth.login',
  'auth.logout',
  'lookup.archive',
  'lookup.create',
  'lookup.restore',
  'lookup.update',
  'site.archive',
  'site.create',
  'site.restore',
  'site.update',
  'user.create',
  'user.disable',
  'user.enable',
  'user.password_change',
  'user.password_reset',
  'user.update',
];

const SELECT =
  'h-9 rounded-md border border-input bg-transparent px-3 text-base shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 md:text-sm';

// Explicit fields: `timeZoneName` cannot be combined with dateStyle/timeStyle.
const formatTime = new Intl.DateTimeFormat('en', {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  timeZoneName: 'short',
});

type Filters = {
  action: string;
  site_id: string;
  /** `YYYY-MM-DD` in the viewer's time zone. */
  from: string;
  to: string;
  entity: { type: string; id: string } | null;
  actor: { id: string; name: string } | null;
};

const EMPTY: Filters = { action: '', site_id: '', from: '', to: '', entity: null, actor: null };

/** Start of a local day as a UTC instant. */
function localDayStart(day: string): string {
  return new Date(`${day}T00:00:00`).toISOString();
}

/** The query string for the filters (`to` is inclusive in the form, exclusive in the API). */
function queryString(filters: Filters): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.action.trim()) params.set('action', filters.action.trim());
  if (filters.site_id) params.set('site_id', filters.site_id);
  if (filters.from) params.set('from', localDayStart(filters.from));
  if (filters.to) {
    const next = new Date(`${filters.to}T00:00:00`);
    next.setDate(next.getDate() + 1);
    params.set('to', next.toISOString());
  }
  if (filters.entity) {
    params.set('entity_type', filters.entity.type);
    params.set('entity_id', filters.entity.id);
  }
  if (filters.actor) params.set('actor_id', filters.actor.id);
  return params;
}

function formatValue(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'string') return value;
  return JSON.stringify(value);
}

/** `field: from → to` lines for updates; `key: value` otherwise. */
export function describeDetails(details: Record<string, unknown>): string[] {
  const changes = details.changes as Record<string, { from: unknown; to: unknown }> | undefined;
  if (changes && typeof changes === 'object') {
    return Object.entries(changes).map(
      ([field, change]) => `${field}: ${formatValue(change.from)} → ${formatValue(change.to)}`,
    );
  }
  return Object.entries(details).map(([key, value]) => `${key}: ${formatValue(value)}`);
}

export function AuditPage() {
  const { user } = useSession();
  const allowed = can(user, 'audit.view');
  const [filters, setFilters] = useState<Filters>(EMPTY);
  const params = queryString(filters);

  const sites = useQuery({
    queryKey: ['sites', { showArchived: true }],
    queryFn: () => api<ListResponse<Site>>('/sites?include_archived=true&limit=500'),
    enabled: allowed,
  });

  const events = useInfiniteQuery({
    queryKey: ['audit-events', params.toString()],
    queryFn: ({ pageParam }) => {
      const page = new URLSearchParams(params);
      page.set('limit', String(PAGE_SIZE));
      page.set('offset', String(pageParam));
      return api<ListResponse<AuditEventItem>>(`/audit-events?${page}`);
    },
    initialPageParam: 0,
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce((n, p) => n + p.items.length, 0);
      return loaded < last.total ? loaded : undefined;
    },
    enabled: allowed,
    placeholderData: keepPreviousData,
  });

  if (!allowed) return <p className="p-6">{t('admin.not_allowed')}</p>;

  const items = events.data?.pages.flatMap((p) => p.items) ?? [];
  const total = events.data?.pages[0]?.total ?? 0;
  const exportParams = new URLSearchParams(params);
  exportParams.set('format', 'csv');

  return (
    <section className="mx-auto max-w-6xl p-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold">{t('audit.title')}</h1>
        <Button asChild variant="outline">
          <a href={`/api/v1/audit-events?${exportParams}`} download>
            {t('audit.export')}
          </a>
        </Button>
      </div>

      <div className="mt-4 flex flex-wrap items-end gap-3">
        <div className="grid gap-2">
          <Label htmlFor="audit-action">{t('audit.filter_action')}</Label>
          <Input
            id="audit-action"
            list="audit-actions"
            value={filters.action}
            onChange={(e) => setFilters({ ...filters, action: e.target.value })}
            autoComplete="off"
            className="w-52"
          />
          <datalist id="audit-actions">
            {KNOWN_ACTIONS.map((action) => (
              <option key={action} value={action} />
            ))}
          </datalist>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="audit-site">{t('audit.site')}</Label>
          <select
            id="audit-site"
            className={SELECT}
            value={filters.site_id}
            onChange={(e) => setFilters({ ...filters, site_id: e.target.value })}
          >
            <option value="">{t('audit.all_sites')}</option>
            {sites.data?.items.map((site) => (
              <option key={site.id} value={site.id}>
                {site.code}
              </option>
            ))}
          </select>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="audit-from">{t('audit.from')}</Label>
          <Input
            id="audit-from"
            type="date"
            value={filters.from}
            onChange={(e) => setFilters({ ...filters, from: e.target.value })}
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="audit-to">{t('audit.to')}</Label>
          <Input
            id="audit-to"
            type="date"
            value={filters.to}
            onChange={(e) => setFilters({ ...filters, to: e.target.value })}
          />
        </div>
      </div>

      {(filters.entity || filters.actor) && (
        <div className="mt-3 flex flex-wrap gap-2">
          {filters.entity && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setFilters({ ...filters, entity: null })}
              aria-label={`${t('audit.clear')}: ${t('audit.filter_record', filters.entity)}`}
            >
              {t('audit.filter_record', filters.entity)} ✕
            </Button>
          )}
          {filters.actor && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setFilters({ ...filters, actor: null })}
              aria-label={`${t('audit.clear')}: ${t('audit.filter_actor', { name: filters.actor.name })}`}
            >
              {t('audit.filter_actor', { name: filters.actor.name })} ✕
            </Button>
          )}
        </div>
      )}

      <p className="mt-4 text-sm text-muted-foreground">
        {events.data && t('audit.count', { count: total })} · {t('audit.times_note')}
      </p>

      {events.isPending && <p className="mt-4 text-muted-foreground">{t('common.loading')}</p>}
      {events.isError && (
        <p role="alert" className="mt-4 text-destructive">
          {t('common.load_error')}
        </p>
      )}
      {events.data && items.length === 0 && (
        <p className="mt-4 text-muted-foreground">{t('audit.empty')}</p>
      )}
      {items.length > 0 && (
        <Table className="mt-4">
          <TableHeader>
            <TableRow>
              <TableHead>{t('audit.when')}</TableHead>
              <TableHead>{t('audit.who')}</TableHead>
              <TableHead>{t('audit.action')}</TableHead>
              <TableHead>{t('audit.record')}</TableHead>
              <TableHead>{t('audit.site')}</TableHead>
              <TableHead>{t('audit.details')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((event) => {
              const actorName = event.actor_name ?? t('audit.system');
              return (
                <TableRow key={event.id} className="align-top">
                  <TableCell className="whitespace-nowrap">
                    <time dateTime={event.occurred_at}>
                      {formatTime.format(new Date(event.occurred_at))}
                    </time>
                  </TableCell>
                  <TableCell>
                    {event.actor_id ? (
                      <button
                        type="button"
                        className="text-left underline-offset-4 hover:underline"
                        title={t('audit.show_actor')}
                        onClick={() =>
                          setFilters({
                            ...filters,
                            actor: { id: event.actor_id as string, name: actorName },
                          })
                        }
                      >
                        {actorName}
                      </button>
                    ) : (
                      actorName
                    )}
                  </TableCell>
                  <TableCell className="font-mono text-xs">{event.action}</TableCell>
                  <TableCell>
                    {event.entity_id ? (
                      <button
                        type="button"
                        className="text-left font-mono text-xs underline-offset-4 hover:underline"
                        title={t('audit.show_record')}
                        onClick={() =>
                          setFilters({
                            ...filters,
                            entity: { type: event.entity_type, id: event.entity_id as string },
                          })
                        }
                      >
                        {event.entity_type} {event.entity_id.slice(-8)}
                      </button>
                    ) : (
                      <span className="font-mono text-xs">{event.entity_type}</span>
                    )}
                  </TableCell>
                  <TableCell>{event.site_code ?? '—'}</TableCell>
                  <TableCell>
                    <ul className="text-xs break-all">
                      {describeDetails(event.details).map((line) => (
                        <li key={line}>{line}</li>
                      ))}
                    </ul>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
      {events.hasNextPage && (
        <Button
          className="mt-4"
          variant="outline"
          disabled={events.isFetchingNextPage}
          onClick={() => void events.fetchNextPage()}
        >
          {t('audit.load_more')}
        </Button>
      )}
    </section>
  );
}
