// Low stock (PRD INV-02, INV-04; DECISIONS B-64): the parts at or below their reorder point
// in the user's sites, by site and part code, with how much is on hand and since when. A site
// filter narrows the list. Each new crossing also notifies the site managers (B-70).

import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { can } from '../../../shared/domain/permissions.ts';
import { t } from '../../../shared/i18n/index.ts';
import type { ListResponse } from '../../../shared/schemas/common.ts';
import type { StockItem } from '../../../shared/schemas/inventory.ts';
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
import { api } from '../../lib/api.ts';
import { formatInstant, formatNumber } from '../../lib/format.ts';
import { useSession } from '../../session.tsx';
import { SELECT_CLASS, useSites } from '../assets/common.tsx';
import { formatQuantity, PARTS_KEY } from './common.tsx';

const PAGE = 100;

export function LowStockPage() {
  const { user } = useSession();
  const sites = useSites();
  const [siteId, setSiteId] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const path = `/parts/low-stock?limit=${limit}${siteId ? `&site_id=${siteId}` : ''}`;
  const allowed = can(user, 'parts.view');
  const list = useQuery({
    queryKey: [...PARTS_KEY, path],
    queryFn: () => api<ListResponse<StockItem>>(path),
    enabled: allowed,
  });

  if (!allowed) return <p className="p-6">{t('admin.not_allowed')}</p>;

  const mySites = (sites.data?.items ?? []).filter(
    (s) => !s.archived_at && can(user, 'parts.view', { site_id: s.id }),
  );
  const zoneOf = (id: string) => mySites.find((s) => s.id === id)?.time_zone ?? 'UTC';
  const items = list.data?.items ?? [];

  return (
    <section className="mx-auto max-w-5xl p-4 sm:p-6">
      <p className="text-sm">
        <Link to="/parts" className="underline">
          {t('nav.parts')}
        </Link>
      </p>
      <h1 className="mt-2 text-2xl font-semibold">{t('parts.low_stock_title')}</h1>
      <p className="mt-2 max-w-2xl text-sm text-muted-foreground">{t('parts.low_stock_body')}</p>
      {mySites.length > 1 && (
        <div className="mt-4 grid max-w-xs gap-2">
          <Label htmlFor="low-stock-site">{t('parts.site')}</Label>
          <select
            id="low-stock-site"
            className={SELECT_CLASS}
            value={siteId}
            onChange={(e) => {
              setSiteId(e.target.value);
              setLimit(PAGE);
            }}
          >
            <option value="">{t('parts.all_my_sites')}</option>
            {mySites.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({s.code})
              </option>
            ))}
          </select>
        </div>
      )}
      <div className="mt-4">
        <ExportButtons path={siteId ? `/parts/low-stock?site_id=${siteId}` : '/parts/low-stock'} />
      </div>
      {list.isError && (
        <p role="alert" className="mt-4 text-destructive">
          {t('common.load_error')}
        </p>
      )}
      {list.data && items.length === 0 && (
        <p className="mt-4 text-muted-foreground">{t('parts.low_stock_empty')}</p>
      )}
      {items.length > 0 && (
        <Table className="mt-4">
          <TableHeader>
            <TableRow>
              <TableHead>{t('parts.site')}</TableHead>
              <TableHead>{t('parts.code')}</TableHead>
              <TableHead>{t('parts.name')}</TableHead>
              <TableHead className="text-right">{t('parts.on_hand')}</TableHead>
              <TableHead className="text-right">{t('parts.reorder_point')}</TableHead>
              <TableHead>{t('parts.low_since')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((i) => (
              <TableRow key={i.stock.id}>
                <TableCell>{i.stock.site_code}</TableCell>
                <TableCell>
                  <Link to={`/parts/${i.part_id}`} className="underline">
                    {i.code}
                  </Link>
                </TableCell>
                <TableCell>{i.name}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatQuantity(i.stock.on_hand, i.unit_code)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {i.stock.reorder_point === null ? '—' : formatNumber(i.stock.reorder_point)}
                </TableCell>
                <TableCell>
                  {i.stock.low_since
                    ? formatInstant(i.stock.low_since, zoneOf(i.stock.site_id))
                    : '—'}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {list.data && list.data.total > items.length && (
        <Button variant="outline" className="mt-2" onClick={() => setLimit(limit + PAGE)}>
          {t('parts.show_more')}
        </Button>
      )}
    </section>
  );
}
