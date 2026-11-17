// The parts picker of the execute screen (INV-03, B-03, B-63, B-77): what was used, with Return;
// the asset's linked parts as large rows, a search for any other part, and a − / + stepper
// (default 1, in the part's unit) before "Use". The use keeps its op_id until it is saved.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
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
import { Input, Label } from '../../components/ui/input.tsx';
import { api } from '../../lib/api.ts';
import { formatQuantity, PARTS_KEY, parseQuantity, partsError } from '../parts/common.tsx';
import { netUse, ReturnDialog } from '../parts/WorkOrderPartsPanel.tsx';

type Choice = { id: string; code: string; name: string; unit_code: string; on_hand: number | null };

export function TechParts({
  wo,
}: {
  wo: { id: string; site_id: string; asset_id: string | null };
}) {
  const queryClient = useQueryClient();
  const [picking, setPicking] = useState(false);
  const [q, setQ] = useState('');
  const [chosen, setChosen] = useState<Choice | null>(null);
  const [quantity, setQuantity] = useState('1');
  const [opId, setOpId] = useState(newId);
  const [error, setError] = useState<string | null>(null);
  const [returning, setReturning] = useState<ReturnType<typeof netUse>[number] | null>(null);

  const used = useQuery({
    queryKey: [...PARTS_KEY, 'wo', wo.id],
    queryFn: () => api<ListResponse<StockMovement>>(`/work-orders/${wo.id}/parts`),
  });
  const linked = useQuery({
    queryKey: [...PARTS_KEY, 'asset', wo.asset_id],
    queryFn: () => api<ListResponse<AssetPart>>(`/assets/${wo.asset_id}/parts`),
    enabled: picking && wo.asset_id !== null,
  });
  const search = q.trim();
  const path = `/parts?limit=20&q=${encodeURIComponent(search)}`;
  const found = useQuery({
    queryKey: [...PARTS_KEY, path],
    queryFn: () => api<ListResponse<Part>>(path),
    enabled: picking && search !== '',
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

  const value = parseQuantity(quantity);
  const use = useMutation({
    mutationFn: (input: { partId: string; quantity: number }) =>
      api<StockMovementResult>(`/work-orders/${wo.id}/parts`, {
        method: 'POST',
        body: {
          op_id: opId,
          part_id: input.partId,
          movement_type: 'consume',
          quantity: input.quantity,
        },
      }),
    onSuccess: () => {
      setOpId(newId());
      setChosen(null);
      setPicking(false);
      setQ('');
      void queryClient.invalidateQueries({ queryKey: PARTS_KEY });
    },
    onError: (err) => setError(partsError(err)),
  });

  function choose(choice: Choice | null) {
    setChosen(choice);
    setQuantity('1');
    setError(null);
    setOpId(newId());
  }

  function stepBy(by: 1 | -1) {
    const next = addQuantity(value ?? 0, by);
    if (next > 0) setQuantity(String(next));
  }

  const totals = netUse(used.data?.items ?? []);

  return (
    <section className="mt-6" aria-labelledby="tech-parts">
      <h2 id="tech-parts" className="text-lg font-semibold">
        {t('parts.wo_title')}
      </h2>
      {used.isError && (
        <p role="alert" className="text-destructive">
          {t('common.load_error')}
        </p>
      )}
      {used.data && totals.length === 0 && (
        <p className="text-sm text-muted-foreground">{t('parts.wo_empty')}</p>
      )}
      {totals.length > 0 && (
        <ul className="mt-2 grid gap-2">
          {totals.map((p) => (
            <li key={p.part_id} className="flex items-center justify-between gap-2">
              <span>
                {p.code} — {p.name}
                <span className="block text-sm font-medium">
                  {t('parts.used_quantity', { quantity: formatQuantity(p.used, p.unit_code) })}
                </span>
              </span>
              {p.used > 0 && (
                <Button
                  variant="outline"
                  className="h-11"
                  onClick={() => setReturning(p)}
                  aria-label={`${t('parts.return')} ${p.code}`}
                >
                  {t('parts.return')}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}

      {!picking ? (
        <Button
          variant="outline"
          className="mt-3 h-12 w-full text-base"
          onClick={() => {
            setPicking(true);
            choose(null);
          }}
        >
          {t('parts.use_part')}
        </Button>
      ) : chosen ? (
        <div className="mt-3 grid gap-3 rounded-lg border p-3">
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
          <form
            className="grid gap-3"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              setError(null);
              if (value !== null) use.mutate({ partId: chosen.id, quantity: value });
            }}
          >
            <Label htmlFor="tech-part-quantity">
              {t('parts.quantity_in', { unit: chosen.unit_code })}
            </Label>
            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                className="size-12 text-xl"
                aria-label={t('tech.quantity_less')}
                disabled={value === null || value <= 1}
                onClick={() => stepBy(-1)}
              >
                −
              </Button>
              <Input
                id="tech-part-quantity"
                type="number"
                inputMode="decimal"
                min={0}
                step={0.001}
                className="h-12 flex-1 text-center text-base"
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
              />
              <Button
                type="button"
                variant="outline"
                className="size-12 text-xl"
                aria-label={t('tech.quantity_more')}
                onClick={() => stepBy(1)}
              >
                +
              </Button>
            </div>
            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                className="h-12 flex-1"
                onClick={() => choose(null)}
              >
                {t('parts.choose_other')}
              </Button>
              <Button
                type="submit"
                className="h-12 flex-1 text-base"
                disabled={value === null || use.isPending}
              >
                {use.isPending ? t('common.saving') : t('parts.use')}
              </Button>
            </div>
          </form>
        </div>
      ) : (
        <div className="mt-3 grid gap-3 rounded-lg border p-3">
          <div className="grid gap-1">
            <Label htmlFor="tech-part-search">{t('parts.search')}</Label>
            <Input
              id="tech-part-search"
              type="search"
              className="h-12 text-base"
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
            <p className="text-sm text-muted-foreground">
              {search === '' ? t('parts.use_search_first') : t('parts.empty')}
            </p>
          )}
          <ul className="grid gap-2">
            {choices.map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  className="block min-h-12 w-full rounded-md border p-3 text-left hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
                  onClick={() => choose(p)}
                >
                  <span className="font-medium">
                    {p.code} — {p.name}
                  </span>
                  <span className="block text-sm text-muted-foreground">
                    {p.on_hand === null
                      ? t('parts.not_stocked')
                      : t('parts.on_hand_here', {
                          quantity: formatQuantity(p.on_hand, p.unit_code),
                        })}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <Button variant="ghost" className="h-11" onClick={() => setPicking(false)}>
            {t('common.cancel')}
          </Button>
        </div>
      )}
      {error && (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {error}
        </p>
      )}
      {returning && (
        <ReturnDialog woId={wo.id} part={returning} onClose={() => setReturning(null)} />
      )}
    </section>
  );
}
