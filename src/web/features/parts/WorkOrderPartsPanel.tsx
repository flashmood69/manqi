// Parts on a work order (PRD INV-03; DECISIONS B-03, B-61, B-63): what was used and returned,
// with the net quantity per part. Those who execute the WO use a part (the asset's linked
// parts are offered first, B-03) or return some of what was used, from and to the stock of the
// WO's site. Each command keeps its op_id until it is saved, so a retry is not counted twice.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { Link } from 'react-router';
import { addQuantity } from '../../../shared/domain/inventory.ts';
import { t } from '../../../shared/i18n/index.ts';
import { newId } from '../../../shared/ids.ts';
import type { ListResponse } from '../../../shared/schemas/common.ts';
import type {
  AssetPart,
  Part,
  StockMovement,
  StockMovementResult,
} from '../../../shared/schemas/inventory.ts';
import { Button } from '../../components/ui/button.tsx';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '../../components/ui/dialog.tsx';
import { Input, Label } from '../../components/ui/input.tsx';
import { api } from '../../lib/api.ts';
import { formatInstant } from '../../lib/format.ts';
import { formatQuantity, PARTS_KEY, parseQuantity, partsError } from './common.tsx';

type PanelWorkOrder = { id: string; site_id: string; asset_id: string | null };

/** A part offered in the "Use part" dialog, with its stock in the WO's site. */
type Choice = { id: string; code: string; name: string; unit_code: string; on_hand: number | null };

/** Net use per part (consumed minus returned), in the order parts were first used. */
export function netUse(movements: StockMovement[]) {
  const byPart = new Map<
    string,
    { part_id: string; code: string; name: string; unit_code: string; used: number }
  >();
  for (const m of movements) {
    const entry = byPart.get(m.part_id) ?? {
      part_id: m.part_id,
      code: m.part_code,
      name: m.part_name,
      unit_code: m.unit_code,
      used: 0,
    };
    entry.used = addQuantity(entry.used, -m.quantity);
    byPart.set(m.part_id, entry);
  }
  return [...byPart.values()];
}

function QuantityForm({
  unitCode,
  submitLabel,
  pending,
  onSubmit,
}: {
  unitCode: string;
  submitLabel: string;
  pending: boolean;
  onSubmit: (quantity: number) => void;
}) {
  const [text, setText] = useState('');
  const value = parseQuantity(text);
  function submit(event: FormEvent) {
    event.preventDefault();
    if (value !== null) onSubmit(value);
  }
  return (
    <form className="flex flex-wrap items-end gap-3" onSubmit={submit} noValidate>
      <div className="grid gap-2">
        <Label htmlFor="wo-part-quantity">{t('parts.quantity_in', { unit: unitCode })}</Label>
        <Input
          id="wo-part-quantity"
          type="number"
          inputMode="decimal"
          min={0}
          step={0.001}
          value={text}
          onChange={(e) => setText(e.target.value)}
          className="w-36"
        />
      </div>
      <Button type="submit" disabled={value === null || pending}>
        {pending ? t('common.saving') : submitLabel}
      </Button>
    </form>
  );
}

function UsePartDialog({ wo, onClose }: { wo: PanelWorkOrder; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [q, setQ] = useState('');
  const [chosen, setChosen] = useState<Choice | null>(null);
  const [opId, setOpId] = useState(newId);
  const [error, setError] = useState<string | null>(null);
  const linked = useQuery({
    queryKey: [...PARTS_KEY, 'asset', wo.asset_id],
    queryFn: () => api<ListResponse<AssetPart>>(`/assets/${wo.asset_id}/parts`),
    enabled: wo.asset_id !== null,
  });
  const search = q.trim();
  const path = `/parts?limit=20&q=${encodeURIComponent(search)}`;
  const found = useQuery({
    queryKey: [...PARTS_KEY, path],
    queryFn: () => api<ListResponse<Part>>(path),
    enabled: search !== '',
  });
  const choices: Choice[] =
    search === ''
      ? (linked.data?.items ?? [])
          .filter((p) => p.stock !== null || p.archived_at === null)
          .map((p) => ({
            id: p.part_id,
            code: p.code,
            name: p.name,
            unit_code: p.unit_code,
            on_hand: p.stock?.on_hand ?? null,
          }))
      : (found.data?.items ?? []).map((p) => ({
          id: p.id,
          code: p.code,
          name: p.name,
          unit_code: p.unit_code,
          on_hand: p.stock.find((s) => s.site_id === wo.site_id)?.on_hand ?? null,
        }));

  const use = useMutation({
    mutationFn: (quantity: number) =>
      api<StockMovementResult>(`/work-orders/${wo.id}/parts`, {
        method: 'POST',
        body: { op_id: opId, part_id: chosen?.id, movement_type: 'consume', quantity },
      }),
    onSuccess: () => {
      setOpId(newId());
      void queryClient.invalidateQueries({ queryKey: PARTS_KEY });
      onClose();
    },
    onError: (err) => setError(partsError(err)),
  });

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogTitle>{t('parts.use_title')}</DialogTitle>
        <DialogDescription>{t('parts.use_hint')}</DialogDescription>
        {chosen ? (
          <div className="grid gap-3">
            <p>
              <span className="font-medium">
                {chosen.code} — {chosen.name}
              </span>
              <span className="block text-sm text-muted-foreground">
                {chosen.on_hand === null
                  ? t('parts.not_stocked')
                  : t('parts.on_hand_here', {
                      quantity: formatQuantity(chosen.on_hand, chosen.unit_code),
                    })}
              </span>
            </p>
            <QuantityForm
              unitCode={chosen.unit_code}
              submitLabel={t('parts.use')}
              pending={use.isPending}
              onSubmit={(quantity) => {
                setError(null);
                use.mutate(quantity);
              }}
            />
            <Button
              variant="outline"
              className="justify-self-start"
              onClick={() => {
                setChosen(null);
                setError(null);
                setOpId(newId());
              }}
            >
              {t('parts.choose_other')}
            </Button>
          </div>
        ) : (
          <>
            <div className="grid gap-2">
              <Label htmlFor="use-part-search">{t('parts.search')}</Label>
              <Input
                id="use-part-search"
                type="search"
                value={q}
                onChange={(e) => setQ(e.target.value)}
              />
            </div>
            {search === '' && wo.asset_id && (
              <h3 className="text-sm font-medium">{t('parts.for_this_asset')}</h3>
            )}
            {(linked.isError || found.isError) && (
              <p role="alert" className="text-destructive">
                {t('common.load_error')}
              </p>
            )}
            {choices.length === 0 && (search !== '' ? found.data : true) && (
              <p className="text-muted-foreground">
                {search === '' ? t('parts.use_search_first') : t('parts.empty')}
              </p>
            )}
            <ul className="grid gap-2">
              {choices.map((p) => (
                <li key={p.id} className="flex items-center justify-between gap-2">
                  <span>
                    {p.code} — {p.name}
                    <span className="block text-sm text-muted-foreground">
                      {p.on_hand === null
                        ? t('parts.not_stocked')
                        : t('parts.on_hand_here', {
                            quantity: formatQuantity(p.on_hand, p.unit_code),
                          })}
                    </span>
                  </span>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setChosen(p)}
                    aria-label={`${t('parts.choose')} ${p.code}`}
                  >
                    {t('parts.choose')}
                  </Button>
                </li>
              ))}
            </ul>
          </>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function ReturnDialog({
  woId,
  part,
  onClose,
}: {
  woId: string;
  part: ReturnType<typeof netUse>[number];
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [opId] = useState(newId);
  const [error, setError] = useState<string | null>(null);
  const back = useMutation({
    mutationFn: (quantity: number) =>
      api<StockMovementResult>(`/work-orders/${woId}/parts`, {
        method: 'POST',
        body: { op_id: opId, part_id: part.part_id, movement_type: 'return', quantity },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: PARTS_KEY });
      onClose();
    },
    onError: (err) => setError(partsError(err)),
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogTitle>{t('parts.return_title', { part: part.code })}</DialogTitle>
        <DialogDescription>
          {t('parts.return_hint', { used: formatQuantity(part.used, part.unit_code) })}
        </DialogDescription>
        <QuantityForm
          unitCode={part.unit_code}
          submitLabel={t('parts.return')}
          pending={back.isPending}
          onSubmit={(quantity) => {
            setError(null);
            back.mutate(quantity);
          }}
        />
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function WorkOrderPartsPanel({
  wo,
  timeZone,
  mayUse,
}: {
  wo: PanelWorkOrder;
  timeZone: string;
  mayUse: boolean;
}) {
  const [dialog, setDialog] = useState<
    { kind: 'use' } | { kind: 'return'; part: ReturnType<typeof netUse>[number] } | null
  >(null);
  const list = useQuery({
    queryKey: [...PARTS_KEY, 'wo', wo.id],
    queryFn: () => api<ListResponse<StockMovement>>(`/work-orders/${wo.id}/parts`),
  });
  const movements = list.data?.items ?? [];
  const totals = netUse(movements);

  return (
    <section className="mt-8" aria-labelledby="wo-parts-title">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="wo-parts-title" className="text-lg font-semibold">
          {t('parts.wo_title')}
        </h2>
        {mayUse && (
          <Button variant="outline" onClick={() => setDialog({ kind: 'use' })}>
            {t('parts.use_part')}
          </Button>
        )}
      </div>
      {list.isError && (
        <p role="alert" className="mt-2 text-destructive">
          {t('common.load_error')}
        </p>
      )}
      {list.data && movements.length === 0 && (
        <p className="mt-2 text-muted-foreground">{t('parts.wo_empty')}</p>
      )}
      {totals.length > 0 && (
        <ul className="mt-3 grid gap-2">
          {totals.map((p) => (
            <li key={p.part_id} className="flex flex-wrap items-center justify-between gap-2">
              <span>
                <Link to={`/parts/${p.part_id}`} className="underline">
                  {p.code} — {p.name}
                </Link>
                <span className="ml-2 font-medium">
                  {t('parts.used_quantity', { quantity: formatQuantity(p.used, p.unit_code) })}
                </span>
              </span>
              {mayUse && p.used > 0 && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setDialog({ kind: 'return', part: p })}
                  aria-label={`${t('parts.return')} ${p.code}`}
                >
                  {t('parts.return')}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {movements.length > 0 && (
        <ul className="mt-3 grid gap-1 text-sm text-muted-foreground">
          {movements.map((m) => (
            <li key={m.id}>
              {t(m.movement_type === 'consume' ? 'parts.used_entry' : 'parts.returned_entry', {
                quantity: formatQuantity(Math.abs(m.quantity), m.unit_code),
                part: m.part_code,
              })}{' '}
              · {m.user_name} · {formatInstant(m.occurred_at, timeZone)}
            </li>
          ))}
        </ul>
      )}
      {dialog?.kind === 'use' && <UsePartDialog wo={wo} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'return' && (
        <ReturnDialog woId={wo.id} part={dialog.part} onClose={() => setDialog(null)} />
      )}
    </section>
  );
}
