// /assets: a searchable, filterable list of the user's assets, or the tree of one site
// (PRD AST-01, AST-06). View, filters and page live in the URL so links and Back work.

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { can } from '../../../shared/domain/permissions.ts';
import { type MessageKey, t } from '../../../shared/i18n/index.ts';
import {
  ASSET_KINDS,
  ASSET_SORTS,
  ASSET_STATUSES,
  type AssetListItem,
  type AssetSort,
} from '../../../shared/schemas/assets.ts';
import type { ListResponse } from '../../../shared/schemas/common.ts';
import { ExportButtons, ImportDialog } from '../../admin/ImportExport.tsx';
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
import { useSession } from '../../session.tsx';
import { SENSORS_KEY } from '../sensors/AssetSensorsPanel.tsx';
import { AssetFormDialog } from './AssetFormDialog.tsx';
import {
  ASSETS_KEY,
  KIND_LABEL,
  SELECT_CLASS,
  STATUS_LABEL,
  StatusBadge,
  useAssetTypes,
  useCriticalities,
  useSites,
} from './common.tsx';
import { PrintLabelsDialog } from './PrintLabelsDialog.tsx';

/** Every sensor of the user's sites, archived too: the sensor import's template (B-89). */
const SENSORS_EXPORT = '/sensors?include_archived=true';

const PAGE_SIZE = 50;
/** Children shown per tree level; a larger level shows a note and a link to the list. */
const TREE_LEVEL_LIMIT = 500;

const SORT_LABEL: Record<AssetSort, MessageKey> = {
  code: 'assets.sort.code',
  '-code': 'assets.sort.code_desc',
  name: 'assets.sort.name',
  '-name': 'assets.sort.name_desc',
  criticality: 'assets.sort.criticality',
  '-criticality': 'assets.sort.criticality_desc',
};

function FilterSelect({
  id,
  label,
  value,
  onChange,
  children,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  children: ReactNode;
}) {
  return (
    <div className="grid gap-1">
      <Label htmlFor={id}>{label}</Label>
      <select
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={SELECT_CLASS}
      >
        {children}
      </select>
    </div>
  );
}

/** The list query without paging: what the label sheet prints and the export contains. */
function labelFilters(query: URLSearchParams): URLSearchParams {
  const filters = new URLSearchParams(query);
  filters.delete('limit');
  filters.delete('offset');
  return filters;
}

function AssetList() {
  const { user } = useSession();
  const [params, setParams] = useSearchParams();
  const [printing, setPrinting] = useState(false);
  const [importing, setImporting] = useState<'assets' | 'sensors' | null>(null);
  const queryClient = useQueryClient();
  const sites = useSites();
  const types = useAssetTypes();
  const criticalities = useCriticalities();

  const filters = {
    q: params.get('q') ?? '',
    site: params.get('site') ?? '',
    kind: params.get('kind') ?? '',
    status: params.get('status') ?? '',
    type: params.get('type') ?? '',
    criticality: params.get('criticality') ?? '',
    sort: (params.get('sort') ?? 'code') as AssetSort,
  };
  const page = Math.max(1, Number(params.get('page') ?? '1') || 1);

  function setFilter(name: string, value: string) {
    const next = new URLSearchParams(params);
    if (value === '') next.delete(name);
    else next.set(name, value);
    next.delete('page');
    setParams(next, { replace: true });
  }

  const query = new URLSearchParams({
    limit: String(PAGE_SIZE),
    offset: String((page - 1) * PAGE_SIZE),
    sort: filters.sort,
  });
  if (filters.q) query.set('q', filters.q);
  if (filters.site) query.set('site_id', filters.site);
  if (filters.kind) query.set('kind', filters.kind);
  if (filters.status) query.set('status', filters.status);
  if (filters.type) query.set('type_id', filters.type);
  if (filters.criticality) query.set('criticality_id', filters.criticality);

  const assets = useQuery({
    queryKey: [...ASSETS_KEY, 'list', query.toString()],
    queryFn: () => api<ListResponse<AssetListItem>>(`/assets?${query}`),
  });

  const siteList = sites.data?.items ?? [];
  const siteCode = new Map(siteList.map((s) => [s.id, s.code]));
  const typeName = new Map((types.data?.items ?? []).map((ty) => [ty.id, ty.name]));
  const criticalityLabel = new Map((criticalities.data?.items ?? []).map((c) => [c.id, c.label]));
  const items = assets.data?.items ?? [];
  const total = assets.data?.total ?? 0;
  const first = (page - 1) * PAGE_SIZE + 1;
  const last = Math.min(page * PAGE_SIZE, total);

  return (
    <div className="mt-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="grid gap-1 sm:col-span-2">
          <Label htmlFor="asset-search">{t('assets.search')}</Label>
          <Input
            id="asset-search"
            type="search"
            value={filters.q}
            onChange={(e) => setFilter('q', e.target.value)}
            className="h-11"
            aria-describedby="asset-search-hint"
          />
          <p id="asset-search-hint" className="text-sm text-muted-foreground">
            {t('assets.search_hint')}
          </p>
        </div>
        {siteList.length > 1 && (
          <FilterSelect
            id="asset-filter-site"
            label={t('assets.site')}
            value={filters.site}
            onChange={(v) => setFilter('site', v)}
          >
            <option value="">{t('assets.all_my_sites')}</option>
            {siteList.map((s) => (
              <option key={s.id} value={s.id}>
                {s.code} · {s.name}
              </option>
            ))}
          </FilterSelect>
        )}
        <FilterSelect
          id="asset-sort"
          label={t('assets.sort')}
          value={filters.sort}
          onChange={(v) => setFilter('sort', v === 'code' ? '' : v)}
        >
          {ASSET_SORTS.map((s) => (
            <option key={s} value={s}>
              {t(SORT_LABEL[s])}
            </option>
          ))}
        </FilterSelect>
        <FilterSelect
          id="asset-filter-kind"
          label={t('assets.kind')}
          value={filters.kind}
          onChange={(v) => setFilter('kind', v)}
        >
          <option value="">{t('assets.any')}</option>
          {ASSET_KINDS.map((k) => (
            <option key={k} value={k}>
              {t(KIND_LABEL[k])}
            </option>
          ))}
        </FilterSelect>
        <FilterSelect
          id="asset-filter-status"
          label={t('assets.status')}
          value={filters.status}
          onChange={(v) => setFilter('status', v)}
        >
          <option value="">{t('assets.any')}</option>
          {ASSET_STATUSES.map((s) => (
            <option key={s} value={s}>
              {t(STATUS_LABEL[s])}
            </option>
          ))}
        </FilterSelect>
        <FilterSelect
          id="asset-filter-type"
          label={t('assets.type')}
          value={filters.type}
          onChange={(v) => setFilter('type', v)}
        >
          <option value="">{t('assets.any')}</option>
          {(types.data?.items ?? []).map((ty) => (
            <option key={ty.id} value={ty.id}>
              {ty.name}
            </option>
          ))}
        </FilterSelect>
        <FilterSelect
          id="asset-filter-criticality"
          label={t('assets.criticality')}
          value={filters.criticality}
          onChange={(v) => setFilter('criticality', v)}
        >
          <option value="">{t('assets.any')}</option>
          {(criticalities.data?.items ?? []).map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
            </option>
          ))}
        </FilterSelect>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        {can(user, 'assets.manage') && assets.data && assets.data.total > 0 && (
          <Button variant="outline" onClick={() => setPrinting(true)}>
            {t('assets.print_labels')}
          </Button>
        )}
        {can(user, 'assets.manage') && (
          <Button variant="outline" onClick={() => setImporting('assets')}>
            {t('import.button')}
          </Button>
        )}
        <ExportButtons path={`/assets?${labelFilters(query)}`} />
      </div>
      {can(user, 'sensors.view') && (
        <fieldset className="mt-3 flex flex-wrap items-center gap-2">
          <legend className="sr-only">{t('sensors.files')}</legend>
          <span aria-hidden="true" className="text-sm font-medium">
            {t('sensors.files')}
          </span>
          {can(user, 'sensors.manage') && (
            <Button variant="outline" size="sm" onClick={() => setImporting('sensors')}>
              {t('import.button')}
            </Button>
          )}
          <ExportButtons path={SENSORS_EXPORT} />
        </fieldset>
      )}
      {importing === 'assets' && (
        <ImportDialog
          what={t('import.what_assets')}
          columns={t('import.assets_columns')}
          endpoint="/assets/import"
          templatePath={`/assets?${labelFilters(query)}`}
          onImported={() => void queryClient.invalidateQueries({ queryKey: ASSETS_KEY })}
          onClose={() => setImporting(null)}
        />
      )}
      {importing === 'sensors' && (
        <ImportDialog
          what={t('import.what_sensors')}
          columns={t('import.sensors_columns')}
          endpoint="/sensors/import"
          templatePath={SENSORS_EXPORT}
          onImported={() => void queryClient.invalidateQueries({ queryKey: SENSORS_KEY })}
          onClose={() => setImporting(null)}
        />
      )}
      {printing && (
        <PrintLabelsDialog
          filters={labelFilters(query)}
          count={total}
          onClose={() => setPrinting(false)}
        />
      )}
      {assets.isPending && <p className="mt-4 text-muted-foreground">{t('common.loading')}</p>}
      {assets.isError && (
        <p role="alert" className="mt-4 text-destructive">
          {t('common.load_error')}
        </p>
      )}
      {assets.data && items.length === 0 && (
        <p className="mt-4 text-muted-foreground">{t('assets.empty')}</p>
      )}
      {items.length > 0 && (
        <>
          <Table className="mt-4">
            <TableHeader>
              <TableRow>
                <TableHead>{t('assets.code')}</TableHead>
                <TableHead>{t('assets.name')}</TableHead>
                <TableHead>{t('assets.status')}</TableHead>
                <TableHead>{t('assets.criticality')}</TableHead>
                <TableHead>{t('assets.kind')}</TableHead>
                <TableHead>{t('assets.type')}</TableHead>
                {siteList.length > 1 && <TableHead>{t('assets.site')}</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((a) => (
                <TableRow key={a.id}>
                  <TableCell className="font-medium">
                    <Link to={`/assets/${a.id}`} className="underline-offset-4 hover:underline">
                      {a.code}
                    </Link>
                  </TableCell>
                  <TableCell>{a.name}</TableCell>
                  <TableCell>
                    <StatusBadge status={a.status} />
                  </TableCell>
                  <TableCell>
                    {a.criticality_id ? (criticalityLabel.get(a.criticality_id) ?? '') : '—'}
                  </TableCell>
                  <TableCell>{t(KIND_LABEL[a.kind])}</TableCell>
                  <TableCell>{a.type_id ? (typeName.get(a.type_id) ?? '') : '—'}</TableCell>
                  {siteList.length > 1 && <TableCell>{siteCode.get(a.site_id) ?? ''}</TableCell>}
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-muted-foreground">
              {t('assets.range', { first, last, total })}
            </p>
            <div className="flex gap-2">
              <Button
                variant="outline"
                disabled={page <= 1}
                onClick={() => setFilter('page', String(page - 1))}
              >
                {t('assets.previous')}
              </Button>
              <Button
                variant="outline"
                disabled={last >= total}
                onClick={() => setFilter('page', String(page + 1))}
              >
                {t('assets.next')}
              </Button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function TreeNode({ asset, siteId }: { asset: AssetListItem; siteId: string }) {
  const [open, setOpen] = useState(false);
  return (
    <li>
      <div className="flex min-h-11 items-center gap-2">
        {asset.has_children ? (
          <Button
            variant="ghost"
            size="icon"
            className="size-11"
            aria-expanded={open}
            aria-label={t(open ? 'assets.tree.collapse' : 'assets.tree.expand', {
              code: asset.code,
            })}
            onClick={() => setOpen(!open)}
          >
            {open ? <ChevronDown /> : <ChevronRight />}
          </Button>
        ) : (
          <span className="size-11 shrink-0" aria-hidden="true" />
        )}
        <Link to={`/assets/${asset.id}`} className="underline-offset-4 hover:underline">
          <span className="font-medium">{asset.code}</span> · {asset.name}
        </Link>
        <span className="text-sm text-muted-foreground">{t(KIND_LABEL[asset.kind])}</span>
        <StatusBadge status={asset.status} />
      </div>
      {open && <TreeLevel siteId={siteId} parentId={asset.id} />}
    </li>
  );
}

function TreeLevel({ siteId, parentId }: { siteId: string; parentId: string | null }) {
  const level = useQuery({
    queryKey: [...ASSETS_KEY, 'tree', siteId, parentId],
    queryFn: () =>
      api<ListResponse<AssetListItem>>(
        `/assets?site_id=${siteId}&parent_id=${parentId ?? 'none'}&limit=${TREE_LEVEL_LIMIT}`,
      ),
  });
  if (level.isPending) return <p className="ml-11 text-muted-foreground">{t('common.loading')}</p>;
  if (level.isError) {
    return (
      <p role="alert" className="ml-11 text-destructive">
        {t('common.load_error')}
      </p>
    );
  }
  const { items, total } = level.data;
  if (parentId === null && items.length === 0) {
    return <p className="mt-4 text-muted-foreground">{t('assets.tree.empty')}</p>;
  }
  return (
    <ul className={parentId === null ? 'mt-4' : 'ml-6 border-l pl-2'}>
      {items.map((a) => (
        <TreeNode key={a.id} asset={a} siteId={siteId} />
      ))}
      {total > items.length && (
        <li className="ml-11 text-sm text-muted-foreground">
          {t('assets.tree.more', { count: total - items.length })}
        </li>
      )}
    </ul>
  );
}

function AssetTree() {
  const [params, setParams] = useSearchParams();
  const sites = useSites();
  const active = (sites.data?.items ?? []).filter((s) => s.archived_at === null);
  const siteId = params.get('site') ?? active[0]?.id ?? '';

  if (sites.isPending) return <p className="mt-4 text-muted-foreground">{t('common.loading')}</p>;
  if (active.length === 0) return <p className="mt-4">{t('assets.no_sites')}</p>;
  return (
    <div className="mt-4">
      <div className="max-w-sm">
        <FilterSelect
          id="asset-tree-site"
          label={t('assets.site')}
          value={siteId}
          onChange={(v) => {
            const next = new URLSearchParams(params);
            next.set('site', v);
            setParams(next, { replace: true });
          }}
        >
          {active.map((s) => (
            <option key={s.id} value={s.id}>
              {s.code} · {s.name}
            </option>
          ))}
        </FilterSelect>
      </div>
      {siteId !== '' && <TreeLevel key={siteId} siteId={siteId} parentId={null} />}
    </div>
  );
}

export function AssetsPage() {
  const { user } = useSession();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [creating, setCreating] = useState(false);
  const view = params.get('view') === 'tree' ? 'tree' : 'list';

  if (!can(user, 'assets.view')) {
    return <p className="p-6">{t('admin.not_allowed')}</p>;
  }
  const mayCreate =
    can(user, 'assets.manage') && (user.role === 'admin' || user.site_ids.length > 0);

  function showView(next: 'list' | 'tree') {
    const p = new URLSearchParams(params);
    if (next === 'tree') p.set('view', 'tree');
    else p.delete('view');
    p.delete('page');
    setParams(p);
  }

  return (
    <section className="mx-auto max-w-6xl p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold">{t('assets.title')}</h1>
        {mayCreate && <Button onClick={() => setCreating(true)}>{t('assets.add')}</Button>}
      </div>
      <fieldset className="mt-4 flex gap-2">
        <legend className="sr-only">{t('assets.view')}</legend>
        <Button
          variant={view === 'list' ? 'default' : 'outline'}
          aria-pressed={view === 'list'}
          onClick={() => showView('list')}
        >
          {t('assets.view_list')}
        </Button>
        <Button
          variant={view === 'tree' ? 'default' : 'outline'}
          aria-pressed={view === 'tree'}
          onClick={() => showView('tree')}
        >
          {t('assets.view_tree')}
        </Button>
      </fieldset>
      {view === 'list' ? <AssetList /> : <AssetTree />}
      {creating && (
        <AssetFormDialog
          asset={null}
          defaults={{ site_id: params.get('site') ?? undefined }}
          onClose={() => setCreating(false)}
          onSaved={(asset) => navigate(`/assets/${asset.id}`)}
        />
      )}
    </section>
  );
}
