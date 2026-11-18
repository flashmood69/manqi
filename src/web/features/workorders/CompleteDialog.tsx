// Completing a work order (DECISIONS B-04, B-52): failure codes for corrective work, an optional
// completion note, and what is still missing per `checkCompletion()` — the same rule the server
// applies — so Complete is only offered once the work order is ready.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import {
  type CompletionMissing,
  checkCompletion,
  DEFAULT_COMPLETION_SETTINGS,
} from '../../../shared/domain/completion.ts';
import type { MessageKey } from '../../../shared/i18n/index.ts';
import { t } from '../../../shared/i18n/index.ts';
import { newId } from '../../../shared/ids.ts';
import type { ListResponse } from '../../../shared/schemas/common.ts';
import type { Lookup } from '../../../shared/schemas/lookups.ts';
import {
  type ChecklistItem,
  WO_FAILURE_CATEGORY,
  WO_FAILURE_FIELDS,
  type WoEvent,
  type WoFailureField,
  type WorkOrder,
  type WorkOrderListItem,
  woNumber,
} from '../../../shared/schemas/work-orders.ts';
import { saveErrorMessage } from '../../admin/errors.ts';
import { Button } from '../../components/ui/button.tsx';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '../../components/ui/dialog.tsx';
import { Label } from '../../components/ui/input.tsx';
import { ApiError, api } from '../../lib/api.ts';
import { SELECT_CLASS } from '../assets/common.tsx';
import { WO_KEY } from './common.tsx';

export const FAILURE_LABEL: Record<WoFailureField, MessageKey> = {
  failure_problem_id: 'wo.failure.problem',
  failure_cause_id: 'wo.failure.cause',
  failure_remedy_id: 'wo.failure.remedy',
};

const MISSING_LABEL: Record<Exclude<CompletionMissing, 'checklist'>, MessageKey> = {
  labor: 'wo.missing.labor',
  photo: 'wo.missing.photo',
  failure_problem: 'wo.missing.failure_problem',
  failure_cause: 'wo.missing.failure_cause',
  failure_remedy: 'wo.missing.failure_remedy',
};

/** The failure codes of each category, archived ones too (stored codes keep their label). */
/**
 * The failure codes per field: from `stored` lookups when given (the offline store, B-82),
 * otherwise from the API (archived included, for the labels of stored codes).
 */
export function useFailureCodes(stored?: readonly Lookup[]): Record<WoFailureField, Lookup[]> {
  const problem = useLookupList(WO_FAILURE_CATEGORY.failure_problem_id, stored);
  const cause = useLookupList(WO_FAILURE_CATEGORY.failure_cause_id, stored);
  const remedy = useLookupList(WO_FAILURE_CATEGORY.failure_remedy_id, stored);
  return { failure_problem_id: problem, failure_cause_id: cause, failure_remedy_id: remedy };
}

function useLookupList(category: string, stored: readonly Lookup[] | undefined): Lookup[] {
  const online = useQuery({
    queryKey: ['lookups', { category, showArchived: true }],
    queryFn: () =>
      api<ListResponse<Lookup>>(`/lookups?category=${category}&include_archived=true&limit=1000`),
    enabled: stored === undefined,
  });
  if (stored !== undefined) return stored.filter((l) => l.category === category);
  return online.data?.items ?? [];
}

/** What is missing, as sentences; checklist steps are named. */
function missingMessages(
  missing: readonly CompletionMissing[],
  stepIds: readonly string[],
  checklist: readonly ChecklistItem[],
): string[] {
  return missing.map((m) => {
    if (m !== 'checklist') return t(MISSING_LABEL[m]);
    const labels = stepIds.map((id) => checklist.find((i) => i.id === id)?.label ?? '');
    return t('wo.missing.checklist', { steps: labels.filter((l) => l !== '').join(', ') });
  });
}

export function CompleteDialog({
  wo,
  events,
  checklist,
  lookups,
  onClose,
  onCompleted,
  submit: send,
}: {
  wo: WorkOrderListItem;
  events: readonly WoEvent[];
  checklist: readonly ChecklistItem[];
  /** Lookups from the offline store (the execute screen, B-82); otherwise read online. */
  lookups?: readonly Lookup[];
  onClose: () => void;
  /** Called once the completion is saved (the execute screen shows who completed it). */
  onCompleted?: () => void;
  /** Sends the transition body; the online route by default, the outbox offline (B-83). */
  submit?: (
    body: { op_id: string; transition: 'complete' } & Record<string, unknown>,
  ) => Promise<unknown>;
}) {
  const queryClient = useQueryClient();
  const failureCodes = useFailureCodes(lookups);
  const [opId] = useState(newId);
  const [codes, setCodes] = useState<Record<WoFailureField, string>>({
    failure_problem_id: wo.failure_problem_id ?? '',
    failure_cause_id: wo.failure_cause_id ?? '',
    failure_remedy_id: wo.failure_remedy_id ?? '',
  });
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [serverMissing, setServerMissing] = useState<string[]>([]);
  const corrective = wo.kind === 'corrective';

  const check = checkCompletion(
    {
      kind: wo.kind,
      required_steps: checklist
        .filter((i) => i.is_required)
        .map((i) => ({ id: i.id, has_result: i.result !== null })),
      labor_count: events.filter((e) => e.event_type === 'labor').length,
      photo_count: events.filter((e) => e.event_type === 'photo').length,
      failure: {
        problem: codes.failure_problem_id || null,
        cause: codes.failure_cause_id || null,
        remedy: codes.failure_remedy_id || null,
      },
    },
    DEFAULT_COMPLETION_SETTINGS,
  );
  const missing = [
    ...missingMessages(check.missing, check.checklist_item_ids, checklist),
    ...serverMissing,
  ];

  const save = useMutation({
    // Through the outbox it is saved on the device, so it must not wait for a network (B-83).
    networkMode: send ? 'always' : 'online',
    mutationFn: () => {
      // Only codes that changed are sent; the server keeps the stored ones (B-52).
      const changed = corrective
        ? Object.fromEntries(
            WO_FAILURE_FIELDS.filter((f) => codes[f] !== '' && codes[f] !== wo[f]).map((f) => [
              f,
              codes[f],
            ]),
          )
        : {};
      const body = {
        op_id: opId,
        transition: 'complete' as const,
        ...changed,
        ...(note.trim() ? { reason: note } : {}),
      };
      return send
        ? send(body)
        : api<WorkOrder>(`/work-orders/${wo.id}/transition`, { method: 'POST', body });
    },
    onSuccess: () => {
      onCompleted?.();
      void queryClient.invalidateQueries({ queryKey: WO_KEY });
      onClose();
    },
    onError: (err) => {
      void queryClient.invalidateQueries({ queryKey: WO_KEY });
      if (err instanceof ApiError && err.code === 'WO_COMPLETION_INCOMPLETE') {
        const details = err.details as {
          missing?: CompletionMissing[];
          checklist_item_ids?: string[];
        };
        setServerMissing(
          missingMessages(details.missing ?? [], details.checklist_item_ids ?? [], checklist),
        );
        return;
      }
      if (err instanceof ApiError && err.code === 'WO_INVALID_TRANSITION') {
        setError(t('wo.error.transition'));
        return;
      }
      setError(saveErrorMessage(err, t('common.error.generic')));
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setServerMissing([]);
    save.mutate();
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogTitle>
          {t('wo.transition_title', {
            action: t('wo.transition.complete'),
            number: woNumber(wo.number),
          })}
        </DialogTitle>
        <DialogDescription className="sr-only">{wo.title}</DialogDescription>
        <form className="grid gap-4" onSubmit={submit} noValidate>
          {corrective &&
            WO_FAILURE_FIELDS.map((field) => {
              const all = failureCodes[field];
              // Active codes, plus the stored one even if archived since.
              const choices = all.filter((c) => c.archived_at === null || c.id === wo[field]);
              return (
                <div key={field} className="grid gap-2">
                  <Label htmlFor={`wo-${field}`}>{t(FAILURE_LABEL[field])}</Label>
                  <select
                    id={`wo-${field}`}
                    className={SELECT_CLASS}
                    value={codes[field]}
                    onChange={(e) => setCodes((c) => ({ ...c, [field]: e.target.value }))}
                  >
                    <option value="">{t('wo.failure.choose')}</option>
                    {choices.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </div>
              );
            })}
          {!corrective && <p className="text-sm">{t('wo.failure.pm')}</p>}
          <div className="grid gap-2">
            <Label htmlFor="wo-complete-note">{t('wo.completion_note')}</Label>
            <textarea
              id="wo-complete-note"
              value={note}
              maxLength={2000}
              rows={3}
              onChange={(e) => setNote(e.target.value)}
              className="rounded-md border bg-background px-3 py-2 text-base md:text-sm"
            />
          </div>
          {missing.length > 0 && (
            <div role="status" className="rounded-md border border-amber-600 p-3 text-sm">
              <p className="font-medium">{t('wo.missing.title')}</p>
              <ul className="mt-1 list-disc pl-5">
                {missing.map((m) => (
                  <li key={m}>{m}</li>
                ))}
              </ul>
            </div>
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={!check.ok || save.isPending}>
              {save.isPending ? t('common.saving') : t('wo.transition.complete')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
