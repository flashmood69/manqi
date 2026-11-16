// A part's stock movements in the user's sites, newest first (PRD INV-02; DECISIONS B-61,
// B-63): when, where, what kind, how much, the work order or reason, and who.

import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { t } from '../../../shared/i18n/index.ts';
import type { ListResponse } from '../../../shared/schemas/common.ts';
import type { StockMovement } from '../../../shared/schemas/inventory.ts';
import type { Site } from '../../../shared/schemas/sites.ts';
import { woNumber } from '../../../shared/schemas/work-orders.ts';
import { Button } from '../../components/ui/button.tsx';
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
import { PARTS_KEY } from './common.tsx';

const PAGE = 50;

/** "+12.5" or "−2" (a real minus sign). */
export function signedQuantity(value: number): string {
  return value > 0 ? `+${formatNumber(value)}` : `−${formatNumber(-value)}`;
}

export function MovementLedger({ partId, sites }: { partId: string; sites: Site[] }) {
  const [limit, setLimit] = useState(PAGE);
  const path = `/parts/${partId}/movements?limit=${limit}`;
  const list = useQuery({
    queryKey: [...PARTS_KEY, 'movements', partId, limit],
    queryFn: () => api<ListResponse<StockMovement>>(path),
  });
  const zoneOf = (siteId: string) => sites.find((s) => s.id === siteId)?.time_zone ?? 'UTC';
  const items = list.data?.items ?? [];

  return (
    <section className="mt-8" aria-labelledby="part-movements-title">
      <h2 id="part-movements-title" className="text-lg font-semibold">
        {t('parts.movements')}
      </h2>
      {list.isError && (
        <p role="alert" className="mt-2 text-destructive">
          {t('common.load_error')}
        </p>
      )}
      {list.data && items.length === 0 && (
        <p className="mt-2 text-muted-foreground">{t('parts.movements_empty')}</p>
      )}
      {items.length > 0 && (
        <Table className="mt-2">
          <TableHeader>
            <TableRow>
              <TableHead>{t('parts.when')}</TableHead>
              <TableHead>{t('parts.site')}</TableHead>
              <TableHead>{t('parts.movement_type')}</TableHead>
              <TableHead className="text-right">{t('parts.quantity')}</TableHead>
              <TableHead>{t('parts.details')}</TableHead>
              <TableHead>{t('parts.by')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((m) => (
              <TableRow key={m.id}>
                <TableCell>{formatInstant(m.occurred_at, zoneOf(m.site_id))}</TableCell>
                <TableCell>{m.site_code}</TableCell>
                <TableCell>{t(`parts.movement.${m.movement_type}`)}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {signedQuantity(m.quantity)} {m.unit_code}
                </TableCell>
                <TableCell>
                  {m.wo_id && m.wo_number !== null ? (
                    <Link to={`/work-orders/${m.wo_id}`} className="underline">
                      {woNumber(m.wo_number)}
                    </Link>
                  ) : (
                    m.reason
                  )}
                </TableCell>
                <TableCell>{m.user_name}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {list.data && list.data.total > items.length && (
        <Button variant="outline" className="mt-2" onClick={() => setLimit(limit + PAGE)}>
          {t('parts.show_more_movements')}
        </Button>
      )}
    </section>
  );
}
