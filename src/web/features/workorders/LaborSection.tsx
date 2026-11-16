// Labor on a work order (PRD WO-09, DECISIONS B-04, B-50): the entries of the timeline with
// their total, and "Log time" (minutes, optional labor category) for those who execute the work.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { t } from '../../../shared/i18n/index.ts';
import { newId } from '../../../shared/ids.ts';
import type { ListResponse } from '../../../shared/schemas/common.ts';
import type { Lookup } from '../../../shared/schemas/lookups.ts';
import { LABOR_MAX_MINUTES, type WoEvent } from '../../../shared/schemas/work-orders.ts';
import { saveErrorMessage } from '../../admin/errors.ts';
import { Button } from '../../components/ui/button.tsx';
import { Input, Label } from '../../components/ui/input.tsx';
import { ApiError, api } from '../../lib/api.ts';
import { formatInstant } from '../../lib/format.ts';
import { SELECT_CLASS } from '../assets/common.tsx';
import { WO_KEY } from './common.tsx';

/** Labor categories, archived ones too (so older entries keep their label). */
export function useLaborCategories() {
  return useQuery({
    queryKey: ['lookups', { category: 'labor_category', showArchived: true }],
    queryFn: () =>
      api<ListResponse<Lookup>>(
        '/lookups?category=labor_category&include_archived=true&limit=1000',
      ),
  });
}

/** "45 min" or "2 h 5 min". */
export function formatMinutes(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return t('wo.minutes', { count: rest });
  if (rest === 0) return t('wo.hours', { hours });
  return t('wo.hours_minutes', { hours, minutes: rest });
}

function laborError(err: unknown): string {
  if (err instanceof ApiError && err.code === 'WO_CLOSED') return t('wo.error.closed');
  return saveErrorMessage(err, t('common.error.generic'));
}

export function LaborSection({
  woId,
  events,
  timeZone,
  mayLog,
}: {
  woId: string;
  events: WoEvent[] | undefined;
  timeZone: string;
  mayLog: boolean;
}) {
  const queryClient = useQueryClient();
  const categories = useLaborCategories();
  const [minutes, setMinutes] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [opId, setOpId] = useState(newId);
  const [error, setError] = useState<string | null>(null);
  const entries = (events ?? []).filter(
    (e): e is WoEvent & { minutes: number } => e.event_type === 'labor' && e.minutes !== null,
  );
  const total = entries.reduce((sum, e) => sum + e.minutes, 0);
  const all = categories.data?.items ?? [];
  const active = all.filter((c) => c.archived_at === null);
  const value = Number(minutes);
  const valid = Number.isInteger(value) && value >= 1 && value <= LABOR_MAX_MINUTES;

  const log = useMutation({
    mutationFn: () =>
      api(`/work-orders/${woId}/labor`, {
        method: 'POST',
        body: {
          op_id: opId,
          minutes: value,
          ...(categoryId ? { labor_category_id: categoryId } : {}),
        },
      }),
    onSuccess: () => {
      setMinutes('');
      setOpId(newId());
      void queryClient.invalidateQueries({ queryKey: [...WO_KEY, woId, 'events'] });
    },
    onError: (err) => setError(laborError(err)),
  });

  return (
    <section className="mt-8">
      <h2 className="text-lg font-semibold">{t('wo.labor')}</h2>
      {entries.length === 0 ? (
        <p className="mt-2 text-muted-foreground">{t('wo.labor_empty')}</p>
      ) : (
        <>
          <ul className="mt-3 grid gap-1">
            {entries.map((e) => (
              <li key={e.id} className="flex flex-wrap gap-x-3 text-sm">
                <span className="font-medium">{formatMinutes(e.minutes)}</span>
                {e.labor_category_id && (
                  <span>{all.find((c) => c.id === e.labor_category_id)?.label ?? ''}</span>
                )}
                <span className="text-muted-foreground">
                  {e.user_name} · {formatInstant(e.occurred_at, timeZone)}
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-sm font-medium">
            {t('wo.labor_total', { total: formatMinutes(total) })}
          </p>
        </>
      )}
      {mayLog && (
        <form
          className="mt-3 flex flex-wrap items-end gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            setError(null);
            log.mutate();
          }}
        >
          <div className="grid w-32 gap-2">
            <Label htmlFor="wo-labor-minutes">{t('wo.labor_minutes')}</Label>
            <Input
              id="wo-labor-minutes"
              type="number"
              inputMode="numeric"
              min={1}
              max={LABOR_MAX_MINUTES}
              step={1}
              value={minutes}
              onChange={(e) => setMinutes(e.target.value)}
            />
          </div>
          {active.length > 0 && (
            <div className="grid gap-2">
              <Label htmlFor="wo-labor-category">{t('wo.labor_category')}</Label>
              <select
                id="wo-labor-category"
                className={SELECT_CLASS}
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
              >
                <option value="">{t('wo.labor_category_none')}</option>
                {active.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>
          )}
          <Button type="submit" variant="outline" disabled={!valid || log.isPending}>
            {t('wo.labor_log')}
          </Button>
        </form>
      )}
      {error && (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}
