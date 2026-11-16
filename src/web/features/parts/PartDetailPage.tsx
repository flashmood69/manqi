// One part (PRD INV-01, INV-02; DECISIONS B-61, B-62, B-63): its stock in each of the user's
// sites with the reorder point, the assets it fits and its stock movements. Admins and
// Managers edit, archive and restore the part; in their sites they stock it, set the reorder
// point, receive and adjust. `on_hand` changes only through stock movements.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { Link, useParams } from 'react-router';
import { can } from '../../../shared/domain/permissions.ts';
import { t } from '../../../shared/i18n/index.ts';
import type { PartDetail, PartStock } from '../../../shared/schemas/inventory.ts';
import type { Site } from '../../../shared/schemas/sites.ts';
import { Button } from '../../components/ui/button.tsx';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '../../components/ui/dialog.tsx';
import { Input, Label } from '../../components/ui/input.tsx';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../components/ui/table.tsx';
import { ApiError, api } from '../../lib/api.ts';
import { formatNumber } from '../../lib/format.ts';
import { useSession } from '../../session.tsx';
import { useSites } from '../assets/common.tsx';
import { formatQuantity, PARTS_KEY, partsError, StockState } from './common.tsx';
import { MovementLedger } from './MovementLedger.tsx';
import { PartFormDialog } from './PartFormDialog.tsx';
import { StockMovementDialog } from './StockMovementDialog.tsx';

function ReorderPointDialog({
  part,
  site,
  stock,
  onClose,
}: {
  part: PartDetail;
  site: Site;
  stock: PartStock | null;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [value, setValue] = useState(stock?.reorder_point?.toString() ?? '');
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () =>
      api<PartStock>(`/parts/${part.id}/stock/${site.id}`, {
        method: 'PUT',
        body: {
          ...(stock ? { version: stock.version } : {}),
          reorder_point: value.trim() === '' ? null : Number(value),
        },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: PARTS_KEY });
      onClose();
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === 'VERSION_CONFLICT') {
        void queryClient.invalidateQueries({ queryKey: PARTS_KEY });
      }
      setError(partsError(err));
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    save.mutate();
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogTitle>
          {stock
            ? t('parts.reorder_title', { site: site.code })
            : t('parts.stock_here_title', { site: site.code })}
        </DialogTitle>
        <DialogDescription>{t('parts.reorder_hint')}</DialogDescription>
        <form className="grid gap-4" onSubmit={submit} noValidate>
          <div className="grid gap-2">
            <Label htmlFor="reorder-point">
              {t('parts.reorder_point_in', { unit: part.unit_code })}
            </Label>
            <Input
              id="reorder-point"
              type="number"
              inputMode="decimal"
              min={0}
              step={0.001}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              className="max-w-48"
            />
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending ? t('common.saving') : t('common.save')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

type DialogState =
  | { kind: 'edit' }
  | { kind: 'reorder'; site: Site; stock: PartStock | null }
  | { kind: 'receive' | 'adjust'; site: Site };

export function PartDetailPage() {
  const { id = '' } = useParams();
  const { user } = useSession();
  const queryClient = useQueryClient();
  const sites = useSites();
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const part = useQuery({
    queryKey: [...PARTS_KEY, 'detail', id],
    queryFn: () => api<PartDetail>(`/parts/${id}`),
  });
  const archive = useMutation({
    mutationFn: (archived: boolean) =>
      api<PartDetail>(`/parts/${id}/${archived ? 'archive' : 'restore'}`, { method: 'POST' }),
    onSuccess: () => {
      setError(null);
      void queryClient.invalidateQueries({ queryKey: PARTS_KEY });
    },
    onError: (err) => setError(partsError(err)),
  });

  if (!can(user, 'parts_catalog.view')) {
    return <p className="p-6">{t('admin.not_allowed')}</p>;
  }
  if (part.isPending) return <p className="p-6 text-muted-foreground">{t('common.loading')}</p>;
  if (part.isError) {
    return (
      <p role="alert" className="p-6 text-destructive">
        {part.error instanceof ApiError && part.error.code === 'NOT_FOUND'
          ? t('parts.not_found')
          : t('common.load_error')}
      </p>
    );
  }

  const data = part.data;
  const manage = can(user, 'parts_catalog.manage');
  // Every site whose stock the user may see: the stock rows, plus active sites not stocked yet.
  const stockSites = (sites.data?.items ?? []).filter(
    (s) =>
      can(user, 'parts.view', { site_id: s.id }) &&
      (!s.archived_at || data.stock.some((st) => st.site_id === s.id)),
  );

  return (
    <section className="mx-auto max-w-4xl p-4 sm:p-6">
      <p className="text-sm">
        <Link to="/parts" className="underline">
          {t('nav.parts')}
        </Link>
      </p>
      <div className="mt-2 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">{data.name}</h1>
          <p className="text-muted-foreground">
            {data.code} · {data.unit_label} ({data.unit_code})
            {data.archived_at && ` · ${t('common.archived')}`}
          </p>
        </div>
        {manage && (
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => setDialog({ kind: 'edit' })}>
              {t('common.edit')}
            </Button>
            <Button
              variant="outline"
              disabled={archive.isPending}
              onClick={() => archive.mutate(!data.archived_at)}
            >
              {data.archived_at ? t('common.restore') : t('common.archive')}
            </Button>
          </div>
        )}
      </div>
      {error && (
        <p role="alert" className="mt-4 text-sm text-destructive">
          {error}
        </p>
      )}

      <section className="mt-8" aria-labelledby="part-stock-title">
        <h2 id="part-stock-title" className="text-lg font-semibold">
          {t('parts.stock')}
        </h2>
        {stockSites.length === 0 && sites.data && (
          <p className="mt-2 text-muted-foreground">{t('parts.no_sites')}</p>
        )}
        {stockSites.length > 0 && (
          <Table className="mt-2">
            <TableHeader>
              <TableRow>
                <TableHead>{t('parts.site')}</TableHead>
                <TableHead>{t('parts.on_hand')}</TableHead>
                <TableHead>{t('parts.reorder_point')}</TableHead>
                <TableHead>{t('common.status')}</TableHead>
                <TableHead className="text-right">{t('common.actions')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {stockSites.map((site) => {
                const stock = data.stock.find((s) => s.site_id === site.id) ?? null;
                const manageSite = can(user, 'parts.manage', { site_id: site.id });
                const canStock = !data.archived_at && manageSite;
                return (
                  <TableRow key={site.id}>
                    <TableCell>
                      {site.name} ({site.code})
                    </TableCell>
                    <TableCell>
                      {stock ? formatQuantity(stock.on_hand, data.unit_code) : '—'}
                    </TableCell>
                    <TableCell>
                      {stock?.reorder_point == null ? '—' : formatNumber(stock.reorder_point)}
                    </TableCell>
                    <TableCell>
                      <StockState stock={stock} />
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex flex-wrap justify-end gap-2">
                        {canStock && (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => setDialog({ kind: 'receive', site })}
                            aria-label={`${t('parts.receive')} ${site.code}`}
                          >
                            {t('parts.receive')}
                          </Button>
                        )}
                        {manageSite && stock && (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => setDialog({ kind: 'adjust', site })}
                            aria-label={`${t('parts.adjust')} ${site.code}`}
                          >
                            {t('parts.adjust')}
                          </Button>
                        )}
                        {canStock && (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => setDialog({ kind: 'reorder', site, stock })}
                            aria-label={`${stock ? t('parts.set_reorder_point') : t('parts.stock_here')} ${site.code}`}
                          >
                            {stock ? t('parts.set_reorder_point') : t('parts.stock_here')}
                          </Button>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </section>

      <section className="mt-8" aria-labelledby="part-assets-title">
        <h2 id="part-assets-title" className="text-lg font-semibold">
          {t('parts.fits_assets')}
        </h2>
        {data.assets.length === 0 ? (
          <p className="mt-2 text-muted-foreground">{t('parts.no_assets')}</p>
        ) : (
          <ul className="mt-2 grid gap-1">
            {data.assets.map((a) => (
              <li key={a.id}>
                <Link to={`/assets/${a.id}`} className="underline">
                  {a.code} — {a.name}
                </Link>
                {a.archived_at && ` · ${t('common.archived')}`}
              </li>
            ))}
          </ul>
        )}
      </section>

      <MovementLedger partId={data.id} sites={sites.data?.items ?? []} />

      {dialog?.kind === 'edit' && <PartFormDialog part={data} onClose={() => setDialog(null)} />}
      {(dialog?.kind === 'receive' || dialog?.kind === 'adjust') && (
        <StockMovementDialog
          part={data}
          site={dialog.site}
          kind={dialog.kind}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'reorder' && (
        <ReorderPointDialog
          part={data}
          site={dialog.site}
          stock={dialog.stock}
          onClose={() => setDialog(null)}
        />
      )}
    </section>
  );
}
