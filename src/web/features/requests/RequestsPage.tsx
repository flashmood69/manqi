// /requests: the review queue for Managers and Admins (new requests routed to them first, with
// a switch to all requests of their sites), the site's requests for Technicians, and "My
// requests" for Requesters (PRD WO-06, B-30, B-43, B-44).

import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { can } from '../../../shared/domain/permissions.ts';
import { t } from '../../../shared/i18n/index.ts';
import type { ListResponse } from '../../../shared/schemas/common.ts';
import {
  REQUEST_STATUSES,
  type RequestStatus,
  requestNumber,
  type WorkRequest,
} from '../../../shared/schemas/requests.ts';
import { ExportButtons } from '../../admin/ImportExport.tsx';
import { Button } from '../../components/ui/button.tsx';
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
import { formatInstant } from '../../lib/format.ts';
import { useSession } from '../../session.tsx';
import { useSites } from '../assets/common.tsx';
import {
  categoryLabel,
  REQUEST_STATUS_LABEL,
  REQUESTS_KEY,
  RequestStatusBadge,
  useWorkCategories,
} from './common.tsx';
import { RequestForm } from './RequestForm.tsx';

type Filter = RequestStatus | 'all';
type Scope = 'routed' | 'all';

export function RequestsPage() {
  const { user } = useSession();
  const reviewer = can(user, 'requests.review');
  const [params, setParams] = useSearchParams();
  // Reviewers start on the queue of new requests; everyone else on all of theirs.
  const filter = (params.get('status') ?? (reviewer ? 'new' : 'all')) as Filter;
  // The review queue opens on "Routed to me" (B-30); routing never hides the others.
  const scope: Scope = reviewer && params.get('scope') !== 'all' ? 'routed' : 'all';
  const sites = useSites();
  const categories = useWorkCategories();
  const list = useQuery({
    queryKey: [...REQUESTS_KEY, { filter, scope }],
    queryFn: () =>
      api<ListResponse<WorkRequest>>(
        `/work-requests?limit=200${filter === 'all' ? '' : `&status=${filter}`}${
          scope === 'routed' ? '&routed=me' : ''
        }`,
      ),
  });
  const exportPath = `/work-requests?${filter === 'all' ? '' : `status=${filter}&`}${
    scope === 'routed' ? 'routed=me' : ''
  }`.replace(/[?&]$/, '');
  function show(next: { status?: string; scope?: Scope }) {
    setParams({ status: next.status ?? filter, scope: next.scope ?? scope });
  }
  const siteList = sites.data?.items ?? [];
  const zoneOf = (siteId: string) => siteList.find((s) => s.id === siteId)?.time_zone ?? 'UTC';

  return (
    <section className="mx-auto max-w-6xl p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold">
          {user.role === 'requester' ? t('requests.my_title') : t('requests.title')}
        </h1>
        <Button asChild>
          <Link to="/requests/new">{t('requests.report')}</Link>
        </Button>
      </div>

      {reviewer && (
        <Tabs
          className="mt-4"
          value={scope}
          onValueChange={(value) => show({ scope: value as Scope })}
        >
          <TabsList aria-label={t('requests.scope')}>
            <TabsTrigger value="routed" {...LIST_PANEL.triggers}>
              {t('requests.scope.routed')}
            </TabsTrigger>
            <TabsTrigger value="all" {...LIST_PANEL.triggers}>
              {t('requests.scope.all')}
            </TabsTrigger>
          </TabsList>
        </Tabs>
      )}

      <Tabs className="mt-4" value={filter} onValueChange={(value) => show({ status: value })}>
        <TabsList aria-label={t('requests.filter')}>
          {REQUEST_STATUSES.map((s) => (
            <TabsTrigger key={s} value={s} {...LIST_PANEL.triggers}>
              {t(REQUEST_STATUS_LABEL[s])}
            </TabsTrigger>
          ))}
          <TabsTrigger value="all" {...LIST_PANEL.triggers}>
            {t('requests.filter.all')}
          </TabsTrigger>
        </TabsList>
      </Tabs>

      {/* Requesters cannot export (PRD §13, B-74). */}
      {can(user, 'dashboard.view') && (
        <div className="mt-4">
          <ExportButtons path={exportPath} />
        </div>
      )}

      <div {...LIST_PANEL.panel}>
        {list.isPending ? (
          <p className="mt-4 text-muted-foreground">{t('common.loading')}</p>
        ) : list.isError ? (
          <p role="alert" className="mt-4 text-destructive">
            {t('common.load_error')}
          </p>
        ) : list.data.items.length === 0 ? (
          <p className="mt-4 text-muted-foreground">{t('requests.empty')}</p>
        ) : (
          <Table className="mt-4">
            <TableHeader>
              <TableRow>
                <TableHead>{t('requests.number')}</TableHead>
                <TableHead>{t('requests.description')}</TableHead>
                <TableHead>{t('requests.asset')}</TableHead>
                <TableHead>{t('requests.category')}</TableHead>
                {user.role !== 'requester' && <TableHead>{t('requests.requester')}</TableHead>}
                <TableHead>{t('requests.created')}</TableHead>
                <TableHead>{t('requests.status')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.data.items.map((r) => (
                <TableRow key={r.id}>
                  <TableCell className="font-medium whitespace-nowrap">
                    <Link to={`/requests/${r.id}`} className="underline-offset-4 hover:underline">
                      {requestNumber(r.number)}
                    </Link>
                  </TableCell>
                  <TableCell className="max-w-xs truncate">{r.description}</TableCell>
                  <TableCell>{r.asset_code ?? '—'}</TableCell>
                  <TableCell>{categoryLabel(categories.data?.items, r.category_id)}</TableCell>
                  {user.role !== 'requester' && <TableCell>{r.requester_name}</TableCell>}
                  <TableCell className="whitespace-nowrap">
                    {formatInstant(r.created_at, zoneOf(r.site_id))}
                  </TableCell>
                  <TableCell>
                    <RequestStatusBadge status={r.status} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>
    </section>
  );
}

const LIST_PANEL = filterTabPanel('requests-list');

/** /requests/new, optionally `?asset=<id>` from an asset page's "Report a problem". */
export function NewRequestPage() {
  const [params] = useSearchParams();
  const assetId = params.get('asset');
  const asset = useQuery({
    queryKey: ['assets', assetId],
    queryFn: () =>
      api<{ id: string; site_id: string; code: string; name: string }>(`/assets/${assetId}`),
    enabled: assetId !== null,
  });
  return (
    <section className="mx-auto max-w-xl p-4 sm:p-6">
      <h1 className="text-2xl font-semibold">{t('requests.report')}</h1>
      <div className="mt-4">
        {assetId !== null && asset.isPending ? (
          <p className="text-muted-foreground">{t('common.loading')}</p>
        ) : (
          <RequestForm initialAsset={asset.data ?? null} />
        )}
      </div>
    </section>
  );
}
