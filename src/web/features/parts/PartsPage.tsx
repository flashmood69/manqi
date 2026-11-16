// Parts: the global catalog with the stock of the user's sites (PRD INV-01, INV-02; DECISIONS
// B-61, B-62). Staff search it; Admins and Managers add parts. A site filter lists what a site
// stocks. The server enforces every permission.

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { can } from '../../../shared/domain/permissions.ts';
import { t } from '../../../shared/i18n/index.ts';
import type { ListResponse } from '../../../shared/schemas/common.ts';
import type { Part } from '../../../shared/schemas/inventory.ts';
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
import { SELECT_CLASS, useSites } from '../assets/common.tsx';
import { formatQuantity, PARTS_KEY, StockState } from './common.tsx';
import { PartFormDialog } from './PartFormDialog.tsx';

const PAGE_SIZE = 200;

export function PartsPage() {
  const { user } = useSession();
  const navigate = useNavigate();
  const sites = useSites();
  const [params, setParams] = useSearchParams();
  const queryClient = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState<'parts' | 'stock' | null>(null);
  const q = params.get('q') ?? '';
  const siteId = params.get('site_id') ?? '';
  const showArchived = params.get('archived') === 'true';

  const query = new URLSearchParams({
    include_archived: String(showArchived),
    limit: String(PAGE_SIZE),
  });
  if (q.trim()) query.set('q', q.trim());
  if (siteId) query.set('site_id', siteId);
  const path = `/parts?${query}`;
  // Exports carry the whole filtered list, not one page.
  const exportQuery = new URLSearchParams(query);
  exportQuery.delete('limit');
  const exportPath = `/parts?${exportQuery}`;
  const stockPath = siteId ? `/parts/stock?site_id=${siteId}` : '/parts/stock';
  const parts = useQuery({
    queryKey: [...PARTS_KEY, path],
    queryFn: () => api<ListResponse<Part>>(path),
  });

  if (!can(user, 'parts_catalog.view')) {
    return <p className="p-6">{t('admin.not_allowed')}</p>;
  }

  function update(changes: Record<string, string>) {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    setParams(next, { replace: true });
  }

  const items = parts.data?.items ?? [];
  const siteChoices = (sites.data?.items ?? []).filter((s) => !s.archived_at);

  return (
    <section className="mx-auto max-w-5xl p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold">{t('parts.title')}</h1>
        <div className="flex flex-wrap gap-2">
          {can(user, 'parts.view') && (
            <Button asChild variant="outline">
              <Link to="/parts/low-stock">{t('parts.low_stock_link')}</Link>
            </Button>
          )}
          {can(user, 'parts_catalog.manage') && (
            <Button onClick={() => setAdding(true)}>{t('parts.add')}</Button>
          )}
        </div>
      </div>
      <p className="mt-2 max-w-2xl text-sm text-muted-foreground">{t('parts.body')}</p>
      <div className="mt-4 grid gap-4 sm:grid-cols-[1fr_16rem]">
        <div className="grid gap-2">
          <Label htmlFor="parts-search">{t('parts.search')}</Label>
          <Input
            id="parts-search"
            type="search"
            value={q}
            onChange={(e) => update({ q: e.target.value })}
            aria-describedby="parts-search-hint"
          />
          <p id="parts-search-hint" className="text-sm text-muted-foreground">
            {t('parts.search_hint')}
          </p>
        </div>
        <div className="grid content-start gap-2">
          <Label htmlFor="parts-site">{t('parts.stocked_at')}</Label>
          <select
            id="parts-site"
            className={SELECT_CLASS}
            value={siteId}
            onChange={(e) => update({ site_id: e.target.value })}
          >
            <option value="">{t('parts.whole_catalog')}</option>
            {siteChoices.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({s.code})
              </option>
            ))}
          </select>
        </div>
      </div>
      <label className="mt-4 flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={showArchived}
          onChange={(e) => update({ archived: e.target.checked ? 'true' : '' })}
          className="size-4"
        />
        {t('common.show_archived')}
      </label>
      <div className="mt-4 flex flex-wrap gap-x-8 gap-y-3">
        <fieldset className="flex flex-wrap items-center gap-2">
          <legend className="sr-only">{t('parts.catalog_files')}</legend>
          <span aria-hidden="true" className="text-sm font-medium">
            {t('parts.catalog_files')}
          </span>
          {can(user, 'parts_catalog.manage') && (
            <Button variant="outline" size="sm" onClick={() => setImporting('parts')}>
              {t('import.button')}
            </Button>
          )}
          <ExportButtons path={exportPath} />
        </fieldset>
        {can(user, 'parts.view') && (
          <fieldset className="flex flex-wrap items-center gap-2">
            <legend className="sr-only">{t('parts.stock_files')}</legend>
            <span aria-hidden="true" className="text-sm font-medium">
              {t('parts.stock_files')}
            </span>
            {can(user, 'parts.manage') && (
              <Button variant="outline" size="sm" onClick={() => setImporting('stock')}>
                {t('import.button')}
              </Button>
            )}
            <ExportButtons path={stockPath} />
          </fieldset>
        )}
      </div>
      {importing && (
        <ImportDialog
          what={importing === 'parts' ? t('import.what_parts') : t('import.what_stock')}
          columns={importing === 'parts' ? t('import.parts_columns') : t('import.stock_columns')}
          endpoint={importing === 'parts' ? '/parts/import' : '/parts/stock/import'}
          templatePath={importing === 'parts' ? '/parts?include_archived=true' : stockPath}
          onImported={() => void queryClient.invalidateQueries({ queryKey: PARTS_KEY })}
          onClose={() => setImporting(null)}
        />
      )}

      {parts.isPending && <p className="mt-4 text-muted-foreground">{t('common.loading')}</p>}
      {parts.isError && (
        <p role="alert" className="mt-4 text-destructive">
          {t('common.load_error')}
        </p>
      )}
      {parts.data && items.length === 0 && (
        <p className="mt-4 text-muted-foreground">{t('parts.empty')}</p>
      )}
      {items.length > 0 && (
        <>
          <Table className="mt-4">
            <TableHeader>
              <TableRow>
                <TableHead>{t('parts.code')}</TableHead>
                <TableHead>{t('parts.name')}</TableHead>
                <TableHead>{t('parts.on_hand')}</TableHead>
                <TableHead>{t('common.status')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((part) => (
                <TableRow key={part.id}>
                  <TableCell className="font-medium whitespace-nowrap">
                    <Link to={`/parts/${part.id}`} className="underline">
                      {part.code}
                    </Link>
                  </TableCell>
                  <TableCell>{part.name}</TableCell>
                  <TableCell>
                    {part.stock.length === 0 ? (
                      <span className="text-muted-foreground">{t('parts.not_stocked')}</span>
                    ) : (
                      <ul className="grid gap-1">
                        {part.stock.map((s) => (
                          <li key={s.id} className="flex flex-wrap items-center gap-2">
                            <span>
                              {t('parts.stock_at', {
                                site: s.site_code,
                                quantity: formatQuantity(s.on_hand, part.unit_code),
                              })}
                            </span>
                            {s.is_low && <StockState stock={s} />}
                          </li>
                        ))}
                      </ul>
                    )}
                  </TableCell>
                  <TableCell>
                    {part.archived_at ? t('common.archived') : t('common.active')}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {parts.data && parts.data.total > items.length && (
            <p className="mt-2 text-sm text-muted-foreground">
              {t('parts.more', { count: parts.data.total - items.length })}
            </p>
          )}
        </>
      )}
      {adding && (
        <PartFormDialog
          part={null}
          onClose={() => setAdding(false)}
          onSaved={(part) => navigate(`/parts/${part.id}`)}
        />
      )}
    </section>
  );
}
