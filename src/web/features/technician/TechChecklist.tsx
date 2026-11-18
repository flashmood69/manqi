// The checklist on the execute screen (B-04, B-50, B-77): one row of large OK / Not OK / N/A
// buttons per step, a number pad for measured values, and after "Not OK" the note box is filled
// with "<step>: Not OK – " so the technician only types the finding.

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { t } from '../../../shared/i18n/index.ts';
import { newId } from '../../../shared/ids.ts';
import type { ChecklistItem, ChecklistResult } from '../../../shared/schemas/work-orders.ts';
import { Button } from '../../components/ui/button.tsx';
import { Input } from '../../components/ui/input.tsx';
import { formatNumber } from '../../lib/format.ts';
import { useQueueOp } from '../../offline/useQueueOp.ts';
import { WO_KEY } from '../workorders/common.tsx';
import { RESULT_LABEL, TAP_RESULTS, transitionError } from '../workorders/WorkOrderDetailPage.tsx';

type ResultInput = { itemId: string; result: ChecklistResult; value?: number; opId: string };

export function TechChecklist({
  woId,
  items,
  onNotOk,
}: {
  woId: string;
  items: ChecklistItem[] | undefined;
  onNotOk: (label: string) => void;
}) {
  const queryClient = useQueryClient();
  const queue = useQueueOp();
  const [values, setValues] = useState<Record<string, string>>({});
  const [failed, setFailed] = useState<ResultInput | null>(null);
  const [error, setError] = useState<string | null>(null);

  const record = useMutation({
    mutationFn: (input: ResultInput) =>
      queue({
        opId: input.opId,
        type: 'set_checklist_result',
        woId,
        payload: {
          item_id: input.itemId,
          result: input.result,
          ...(input.value !== undefined ? { value: input.value } : {}),
        },
      }),
    // Saved on the device (B-83).
    networkMode: 'always',
    onSuccess: (_data, input) => {
      setFailed(null);
      if (input.result === 'value') setValues((v) => ({ ...v, [input.itemId]: '' }));
      void queryClient.invalidateQueries({ queryKey: [...WO_KEY, woId, 'checklist'] });
      void queryClient.invalidateQueries({ queryKey: [...WO_KEY, woId, 'events'] });
    },
    onError: (err, input) => {
      setFailed(input);
      setError(transitionError(err));
    },
  });

  function send(input: Omit<ResultInput, 'opId'>, label: string) {
    setError(null);
    record.mutate({ ...input, opId: newId() });
    if (input.result === 'not_ok') onNotOk(label);
  }

  const list = items ?? [];
  if (list.length === 0) return null;
  const required = list.filter((i) => i.is_required);
  const done = required.filter((i) => i.result !== null).length;

  return (
    <section className="mt-6" aria-labelledby="tech-checklist">
      <h2 id="tech-checklist" className="text-lg font-semibold">
        {t('wo.checklist')}
      </h2>
      {required.length > 0 && (
        <p className="text-sm text-muted-foreground">
          {t('wo.checklist_progress', { done, total: required.length })}
        </p>
      )}
      <ol className="mt-3 grid gap-3">
        {list.map((item) => (
          <li key={item.id} className="rounded-lg border p-3">
            <p className="font-medium">
              {item.label}
              {item.is_required && (
                <span className="ml-2 text-xs font-normal text-muted-foreground">
                  ({t('wo.checklist_required')})
                </span>
              )}
            </p>
            {item.result === 'value' && item.value !== null && (
              <p className="text-sm">{formatNumber(item.value)}</p>
            )}
            <div className="mt-2 grid grid-cols-3 gap-2">
              {TAP_RESULTS.map((result) => (
                <Button
                  key={result}
                  type="button"
                  variant={item.result === result ? 'default' : 'outline'}
                  aria-pressed={item.result === result}
                  aria-label={t('wo.result_for', {
                    result: t(RESULT_LABEL[result]),
                    label: item.label,
                  })}
                  disabled={record.isPending}
                  className="h-12 text-base"
                  onClick={() => send({ itemId: item.id, result }, item.label)}
                >
                  {t(RESULT_LABEL[result])}
                </Button>
              ))}
            </div>
            <form
              className="mt-2 flex gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                send(
                  { itemId: item.id, result: 'value', value: Number(values[item.id]) },
                  item.label,
                );
              }}
            >
              <Input
                type="number"
                inputMode="decimal"
                step="any"
                className="h-12 flex-1 text-base"
                aria-label={t('wo.result_value_for', { label: item.label })}
                value={values[item.id] ?? ''}
                onChange={(e) => setValues((v) => ({ ...v, [item.id]: e.target.value }))}
              />
              <Button
                type="submit"
                variant="outline"
                className="h-12"
                aria-label={t('wo.result_value_save_for', { label: item.label })}
                disabled={
                  record.isPending ||
                  (values[item.id] ?? '').trim() === '' ||
                  !Number.isFinite(Number(values[item.id]))
                }
              >
                {t('wo.result_value_save')}
              </Button>
            </form>
          </li>
        ))}
      </ol>
      {error && (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {error}{' '}
          {failed && (
            <button
              type="button"
              className="min-h-11 font-medium underline underline-offset-4"
              onClick={() => {
                setError(null);
                record.mutate(failed);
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
