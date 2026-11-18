// Labor on the execute screen (WO-09, B-50, B-77): one tap logs 15–120 minutes or the time since
// the technician started the work, with the labor category last used on this device. "Other…"
// opens a minutes field. A failed entry keeps its op_id for "Retry", so it is never logged twice.

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { t } from '../../../shared/i18n/index.ts';
import { newId } from '../../../shared/ids.ts';
import type { Lookup } from '../../../shared/schemas/lookups.ts';
import { LABOR_MAX_MINUTES, type WoEvent } from '../../../shared/schemas/work-orders.ts';
import { Button } from '../../components/ui/button.tsx';
import { Input, Label } from '../../components/ui/input.tsx';
import { useQueueOp } from '../../offline/useQueueOp.ts';
import { SELECT_CLASS } from '../assets/common.tsx';
import { WO_KEY } from '../workorders/common.tsx';
import { formatMinutes } from '../workorders/LaborSection.tsx';
import { transitionError } from '../workorders/WorkOrderDetailPage.tsx';
import {
  minutesSinceStart,
  QUICK_MINUTES,
  readLaborCategory,
  writeLaborCategory,
} from './quick.ts';

type Entry = { opId: string; minutes: number; categoryId: string };

export function QuickLabor({
  woId,
  events,
  userId,
  working,
  categories,
}: {
  woId: string;
  events: WoEvent[] | undefined;
  userId: string;
  /** In progress: "Since start" is offered. */
  working: boolean;
  /** Labor categories from the offline store (B-82). */
  categories: readonly Lookup[];
}) {
  const queryClient = useQueryClient();
  const queue = useQueueOp();
  const active = categories.filter((c) => c.archived_at === null);
  const [chosen, setChosen] = useState(readLaborCategory);
  // A remembered category that was archived since is not offered.
  const categoryId = active.some((c) => c.id === chosen) ? chosen : '';
  const [other, setOther] = useState<string | null>(null);
  const [failed, setFailed] = useState<Entry | null>(null);
  const [logged, setLogged] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const entries = (events ?? []).filter((e) => e.event_type === 'labor' && e.minutes !== null);
  const total = entries.reduce((sum, e) => sum + (e.minutes ?? 0), 0);
  const sinceStart = working && events ? minutesSinceStart(events, userId, new Date()) : null;

  const log = useMutation({
    mutationFn: (entry: Entry) =>
      queue({
        opId: entry.opId,
        type: 'log_labor',
        woId,
        payload: {
          minutes: entry.minutes,
          ...(entry.categoryId ? { labor_category_id: entry.categoryId } : {}),
        },
      }),
    // Saved on the device (B-83).
    networkMode: 'always',
    onSuccess: (_data, entry) => {
      setFailed(null);
      setOther(null);
      setLogged(entry.minutes);
      void queryClient.invalidateQueries({ queryKey: [...WO_KEY, woId, 'events'] });
    },
    onError: (err, entry) => {
      setFailed(entry);
      setError(transitionError(err));
    },
  });

  function logMinutes(minutes: number) {
    setError(null);
    setLogged(null);
    log.mutate({ opId: newId(), minutes, categoryId });
  }

  const otherValue = Number(other);
  const otherValid =
    other !== null &&
    Number.isInteger(otherValue) &&
    otherValue >= 1 &&
    otherValue <= LABOR_MAX_MINUTES;
  const chip = 'h-12 text-base';

  return (
    <section className="mt-6" aria-labelledby="tech-labor">
      <h2 id="tech-labor" className="text-lg font-semibold">
        {t('wo.labor')}
      </h2>
      <p className="text-sm text-muted-foreground">
        {entries.length === 0
          ? t('wo.labor_empty')
          : t('wo.labor_total', { total: formatMinutes(total) })}
      </p>
      {active.length > 0 && (
        <div className="mt-2 grid gap-1">
          <Label htmlFor="tech-labor-category">{t('wo.labor_category')}</Label>
          <select
            id="tech-labor-category"
            className={`${SELECT_CLASS} h-12`}
            value={categoryId}
            onChange={(e) => {
              setChosen(e.target.value);
              writeLaborCategory(e.target.value);
            }}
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
      <div className="mt-3 grid grid-cols-3 gap-2">
        {sinceStart !== null && (
          <Button
            type="button"
            className={`${chip} col-span-3`}
            disabled={log.isPending}
            onClick={() => logMinutes(sinceStart)}
          >
            {t('tech.labor_since_start', { time: formatMinutes(sinceStart) })}
          </Button>
        )}
        {QUICK_MINUTES.map((minutes) => (
          <Button
            key={minutes}
            type="button"
            variant="outline"
            className={chip}
            disabled={log.isPending}
            aria-label={t('tech.labor_log_for', { time: formatMinutes(minutes) })}
            onClick={() => logMinutes(minutes)}
          >
            {formatMinutes(minutes)}
          </Button>
        ))}
      </div>
      {other === null ? (
        <Button type="button" variant="ghost" className="mt-2 h-11" onClick={() => setOther('')}>
          {t('tech.labor_other')}
        </Button>
      ) : (
        <form
          className="mt-3 flex items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (otherValid) logMinutes(otherValue);
          }}
        >
          <div className="grid flex-1 gap-1">
            <Label htmlFor="tech-labor-minutes">{t('wo.labor_minutes')}</Label>
            <Input
              id="tech-labor-minutes"
              type="number"
              inputMode="numeric"
              min={1}
              max={LABOR_MAX_MINUTES}
              step={1}
              className="h-12 text-base"
              value={other}
              onChange={(e) => setOther(e.target.value)}
            />
          </div>
          <Button type="submit" className="h-12" disabled={!otherValid || log.isPending}>
            {t('wo.labor_log')}
          </Button>
        </form>
      )}
      <p role="status" className="mt-1 text-sm text-muted-foreground">
        {logged !== null ? t('tech.labor_logged', { time: formatMinutes(logged) }) : ''}
      </p>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}{' '}
          {failed && (
            <button
              type="button"
              className="min-h-11 font-medium underline underline-offset-4"
              onClick={() => {
                setError(null);
                log.mutate(failed);
              }}
            >
              {t('tech.retry')}
            </button>
          )}
        </p>
      )}
    </section>
  );
}
