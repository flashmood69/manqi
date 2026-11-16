// The asset page's Spare parts panel (PRD INV-01; DECISIONS B-03, B-62): the parts that fit
// the asset with their stock in its site. Admins and Managers of the site link and unlink
// parts. These links are also a work order's informational required parts (B-03, B-61).

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { can } from '../../../shared/domain/permissions.ts';
import { t } from '../../../shared/i18n/index.ts';
import type { ListResponse } from '../../../shared/schemas/common.ts';
import type { AssetPart, Part } from '../../../shared/schemas/inventory.ts';
import { Button } from '../../components/ui/button.tsx';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '../../components/ui/dialog.tsx';
import { Input, Label } from '../../components/ui/input.tsx';
import { api } from '../../lib/api.ts';
import { useSession } from '../../session.tsx';
import { formatQuantity, PARTS_KEY, partsError, StockState } from './common.tsx';

type PanelAsset = { id: string; site_id: string; code: string };

function LinkPartDialog({
  asset,
  linked,
  onLink,
  onClose,
}: {
  asset: PanelAsset;
  linked: Set<string>;
  onLink: (partId: string) => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState('');
  const path = `/parts?limit=20${q.trim() ? `&q=${encodeURIComponent(q.trim())}` : ''}`;
  const parts = useQuery({
    queryKey: [...PARTS_KEY, path],
    queryFn: () => api<ListResponse<Part>>(path),
  });
  const items = (parts.data?.items ?? []).filter((p) => !linked.has(p.id));
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogTitle>{t('parts.link_title', { asset: asset.code })}</DialogTitle>
        <DialogDescription className="sr-only">{t('parts.link_hint')}</DialogDescription>
        <div className="grid gap-2">
          <Label htmlFor="link-part-search">{t('parts.search')}</Label>
          <Input
            id="link-part-search"
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        {parts.isError && (
          <p role="alert" className="text-destructive">
            {t('common.load_error')}
          </p>
        )}
        {parts.data && items.length === 0 && (
          <p className="text-muted-foreground">{t('parts.empty')}</p>
        )}
        <ul className="grid gap-2">
          {items.map((p) => (
            <li key={p.id} className="flex items-center justify-between gap-2">
              <span>
                {p.code} — {p.name}
              </span>
              <Button
                variant="outline"
                size="sm"
                onClick={() => onLink(p.id)}
                aria-label={`${t('parts.link')} ${p.code}`}
              >
                {t('parts.link')}
              </Button>
            </li>
          ))}
        </ul>
        <div className="flex justify-end">
          <Button variant="outline" onClick={onClose}>
            {t('parts.done')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function AssetPartsPanel({ asset }: { asset: PanelAsset }) {
  const { user } = useSession();
  const queryClient = useQueryClient();
  const [linking, setLinking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = [...PARTS_KEY, 'asset', asset.id];
  const list = useQuery({
    queryKey: key,
    queryFn: () => api<ListResponse<AssetPart>>(`/assets/${asset.id}/parts`),
  });
  const set = useMutation({
    mutationFn: ({ partId, linked }: { partId: string; linked: boolean }) =>
      api<ListResponse<AssetPart>>(`/assets/${asset.id}/parts/${partId}`, {
        method: 'PUT',
        body: { linked },
      }),
    onSuccess: (result) => {
      setError(null);
      queryClient.setQueryData(key, result);
      void queryClient.invalidateQueries({ queryKey: PARTS_KEY });
    },
    onError: (err) => setError(partsError(err)),
  });
  const manage = can(user, 'parts.manage', { site_id: asset.site_id });
  const items = list.data?.items ?? [];

  return (
    <section className="mt-8" aria-labelledby="asset-parts-title">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="asset-parts-title" className="text-lg font-semibold">
          {t('parts.asset_title')}
        </h2>
        {manage && (
          <Button variant="outline" onClick={() => setLinking(true)}>
            {t('parts.link_part')}
          </Button>
        )}
      </div>
      {error && (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {error}
        </p>
      )}
      {list.isError && (
        <p role="alert" className="mt-2 text-destructive">
          {t('common.load_error')}
        </p>
      )}
      {list.data && items.length === 0 && (
        <p className="mt-2 text-muted-foreground">{t('parts.asset_empty')}</p>
      )}
      {items.length > 0 && (
        <ul className="mt-2 grid gap-2">
          {items.map((p) => (
            <li key={p.part_id} className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex flex-wrap items-center gap-2">
                <Link to={`/parts/${p.part_id}`} className="underline">
                  {p.code} — {p.name}
                </Link>
                <span className="text-muted-foreground">
                  {p.stock
                    ? t('parts.on_hand_here', {
                        quantity: formatQuantity(p.stock.on_hand, p.unit_code),
                      })
                    : t('parts.not_stocked')}
                </span>
                {p.stock?.is_low && <StockState stock={p.stock} />}
                {p.archived_at && (
                  <span className="text-muted-foreground">{t('common.archived')}</span>
                )}
              </span>
              {manage && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={set.isPending}
                  onClick={() => set.mutate({ partId: p.part_id, linked: false })}
                  aria-label={`${t('parts.unlink')} ${p.code}`}
                >
                  {t('parts.unlink')}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {linking && (
        <LinkPartDialog
          asset={asset}
          linked={new Set(items.map((p) => p.part_id))}
          onLink={(partId) => set.mutate({ partId, linked: true })}
          onClose={() => setLinking(false)}
        />
      )}
    </section>
  );
}
