// /work-orders/:id: one work order (PRD WO-01–04): its details, the status actions the user may
// take now (B-02, B-39), editing and planning (B-40), the checklist with its results (B-42, B-50),
// photos (B-49), labor (B-50), the alerts of a rule work order (B-98) and the timeline of
// everything that happened.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, type ReactNode, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { can } from '../../../shared/domain/permissions.ts';
import {
  allowsFollowUp,
  availableTransitions,
  DEFAULT_WORK_ORDER_SETTINGS,
  WO_TRANSITIONS,
  type WoTransitionName,
  workOrderSettingsFor,
} from '../../../shared/domain/workorder.ts';
import { t } from '../../../shared/i18n/index.ts';
import { newId } from '../../../shared/ids.ts';
import type { ListResponse } from '../../../shared/schemas/common.ts';
import {
  type ChecklistItem,
  type ChecklistResult,
  WO_FAILURE_FIELDS,
  WO_HOLD_REASONS,
  type WoEvent,
  type WoHoldReason,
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
import { Input, Label } from '../../components/ui/input.tsx';
import { ApiError, api } from '../../lib/api.ts';
import { formatDay, formatInstant, formatNumber } from '../../lib/format.ts';
import { useSession } from '../../session.tsx';
import { WoAlerts } from '../alerts/WoAlerts.tsx';
import { useSites } from '../assets/common.tsx';
import { WorkOrderPartsPanel } from '../parts/WorkOrderPartsPanel.tsx';
import { categoryLabel, useWorkCategories } from '../requests/common.tsx';
import { CompleteDialog, FAILURE_LABEL, useFailureCodes } from './CompleteDialog.tsx';
import {
  HOLD_REASON_LABEL,
  KIND_LABEL,
  PRIORITY_LABEL,
  statusLabel,
  TRANSITION_LABEL,
  WO_KEY,
  WO_STATUS_LABEL,
  WoStatusBadge,
} from './common.tsx';
import { formatMinutes, LaborSection, useLaborCategories } from './LaborSection.tsx';
import { PhotoGallery } from './PhotoGallery.tsx';
import { WorkOrderFormDialog } from './WorkOrderFormDialog.tsx';

export const TEXTAREA_CLASS = 'rounded-md border bg-background px-3 py-2 text-base md:text-sm';

/** The message for a failed status change. */
export function transitionError(err: unknown): string {
  if (!(err instanceof ApiError)) return t('common.error.generic');
  switch (err.code) {
    case 'WO_INVALID_TRANSITION':
      return t('wo.error.transition');
    case 'WO_NO_ASSIGNEE':
      return t('wo.error.no_assignee');
    case 'WO_VERIFIER_IS_COMPLETER':
      return t('wo.error.verifier');
    case 'WO_CLOSED':
      return t('wo.error.closed');
    default:
      return saveErrorMessage(err, t('common.error.generic'));
  }
}

export function WorkOrderDetailPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const { user } = useSession();
  const queryClient = useQueryClient();
  const sites = useSites();
  const categories = useWorkCategories();
  const [dialog, setDialog] = useState<'edit' | 'follow_up' | WoTransitionName | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const detail = useQuery({
    queryKey: [...WO_KEY, id],
    queryFn: () => api<WorkOrderListItem>(`/work-orders/${id}`),
    retry: false,
  });
  const events = useQuery({
    queryKey: [...WO_KEY, id, 'events'],
    queryFn: () => api<WoEvent[]>(`/work-orders/${id}/events`),
    enabled: detail.isSuccess,
  });
  const checklist = useChecklist(id);
  const failureCodes = useFailureCodes();

  const quick = useMutation({
    mutationFn: (transition: WoTransitionName) =>
      api(`/work-orders/${id}/transition`, {
        method: 'POST',
        body: { op_id: newId(), transition },
      }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: WO_KEY }),
    onError: (err) => {
      setActionError(transitionError(err));
      void queryClient.invalidateQueries({ queryKey: WO_KEY });
    },
  });

  if (detail.isPending) return <p className="p-6 text-muted-foreground">{t('common.loading')}</p>;
  if (detail.isError) {
    const notFound = detail.error instanceof ApiError && detail.error.code === 'NOT_FOUND';
    return (
      <section className="mx-auto max-w-3xl p-6">
        <h1 className="text-2xl font-semibold">
          {notFound ? t('wo.not_found') : t('common.load_error')}
        </h1>
        <Button asChild variant="outline" className="mt-4">
          <Link to="/work-orders">{t('wo.back')}</Link>
        </Button>
      </section>
    );
  }

  const wo = detail.data;
  const site = (sites.data?.items ?? []).find((s) => s.id === wo.site_id);
  const timeZone = site?.time_zone ?? 'UTC';
  const closed = wo.status === 'verified' || wo.status === 'cancelled';
  const mayPlan = !closed && can(user, 'work_orders.plan', { site_id: wo.site_id });
  const mayExecute =
    !closed &&
    can(user, 'work_orders.execute', { site_id: wo.site_id, assignee_id: wo.assignee_id });
  // Who completed it last (for "verifier is not the completer") and who verified it (B-53).
  const latest = [...(events.data ?? [])].reverse();
  const completion = latest.find((e) => e.to_status === 'completed');
  const verification = latest.find((e) => e.to_status === 'verified');
  const completedBy = completion?.user_id ?? null;
  const mayFollowUp =
    allowsFollowUp(wo.status, DEFAULT_WORK_ORDER_SETTINGS) &&
    can(user, 'work_orders.create', { site_id: wo.site_id, wo_kind: 'corrective' });
  const actions = availableTransitions(
    user,
    {
      site_id: wo.site_id,
      status: wo.status,
      assignee_id: wo.assignee_id,
      completed_by: completedBy,
    },
    workOrderSettingsFor(user),
  );

  function act(transition: WoTransitionName) {
    setActionError(null);
    // Complete checks its rules and takes failure codes (B-52); hold needs its reason code,
    // reopen and cancel a reason text: those open a dialog.
    // Verify is final: it asks first (B-53).
    if (transition === 'complete' || transition === 'verify') setDialog(transition);
    else if (WO_TRANSITIONS[transition].reason === 'none') quick.mutate(transition);
    else setDialog(transition);
  }

  return (
    <section className="mx-auto max-w-4xl p-4 sm:p-6">
      <Link to="/work-orders" className="text-sm text-muted-foreground hover:underline">
        {t('wo.back')}
      </Link>
      <div className="mt-2 flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-sm text-muted-foreground">{woNumber(wo.number)}</p>
          <h1 className="text-2xl font-semibold">{wo.title}</h1>
          <p className="mt-1 flex flex-wrap items-center gap-2 text-sm">
            <WoStatusBadge status={wo.status} holdReason={wo.hold_reason} />
            <span>{t(PRIORITY_LABEL[wo.priority])}</span>
            <span className="text-muted-foreground">{t(KIND_LABEL[wo.kind])}</span>
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {actions.map((transition) => (
            <Button
              key={transition}
              variant={transition === 'cancel' ? 'outline' : 'default'}
              disabled={quick.isPending}
              onClick={() => act(transition)}
            >
              {t(TRANSITION_LABEL[transition])}
            </Button>
          ))}
          {mayPlan && (
            <Button variant="outline" onClick={() => setDialog('edit')}>
              {t('common.edit')}
            </Button>
          )}
          {mayFollowUp && (
            <Button variant="outline" onClick={() => setDialog('follow_up')}>
              {t('wo.follow_up_create')}
            </Button>
          )}
          <Button asChild variant="outline">
            <a href={`/api/v1/work-orders/${wo.id}/report.pdf`} download>
              {t('wo.print_pdf')}
            </a>
          </Button>
        </div>
      </div>
      {actionError && (
        <p role="alert" className="mt-4 text-sm text-destructive">
          {actionError}
        </p>
      )}
      {(wo.status === 'completed' || wo.status === 'verified') && completion && (
        <p className="mt-3 text-sm">
          {t('wo.completed_by', {
            name: completion.user_name,
            time: formatInstant(completion.occurred_at, timeZone),
          })}
          {wo.status === 'verified' && verification && (
            <>
              {' · '}
              {t('wo.verified_by', {
                name: verification.user_name,
                time: formatInstant(verification.occurred_at, timeZone),
              })}
            </>
          )}
        </p>
      )}
      {wo.parent_wo_id && wo.parent_number !== null && (
        <p className="mt-3 text-sm">
          {t('wo.follow_up_of')}{' '}
          <Link to={`/work-orders/${wo.parent_wo_id}`} className="underline underline-offset-4">
            {woNumber(wo.parent_number)}
          </Link>
        </p>
      )}

      {wo.description && <p className="mt-6 whitespace-pre-wrap">{wo.description}</p>}

      <dl className="mt-6 grid gap-4 sm:grid-cols-3">
        <Detail label={t('wo.field.site')}>{site ? `${site.code} · ${site.name}` : ''}</Detail>
        <Detail label={t('wo.field.asset')}>
          {wo.asset_id && wo.asset_code ? (
            <Link to={`/assets/${wo.asset_id}`} className="underline-offset-4 hover:underline">
              {wo.asset_code} · {wo.asset_name}
            </Link>
          ) : (
            '—'
          )}
        </Detail>
        <Detail label={t('wo.field.category')}>
          {categoryLabel(categories.data?.items, wo.category_id)}
        </Detail>
        <Detail label={t('wo.field.assignee')}>{wo.assignee_name ?? t('wo.unassigned')}</Detail>
        <Detail label={t('wo.field.planned')}>
          {wo.planned_start_on ? formatDay(wo.planned_start_on) : '—'}
        </Detail>
        <Detail label={t('wo.field.due')}>{wo.due_on ? formatDay(wo.due_on) : '—'}</Detail>
        <Detail label={t('wo.field.estimate')}>
          {wo.estimated_minutes === null ? '—' : t('wo.minutes', { count: wo.estimated_minutes })}
        </Detail>
        <Detail label={t('wo.field.created')}>{formatInstant(wo.created_at, timeZone)}</Detail>
        {wo.kind === 'preventive' ? (
          <Detail label={t('wo.failure.code')}>PM</Detail>
        ) : (
          WO_FAILURE_FIELDS.map((field) => (
            <Detail key={field} label={t(FAILURE_LABEL[field])}>
              {failureCodes[field].find((c) => c.id === wo[field])?.label ?? '—'}
            </Detail>
          ))
        )}
        {wo.request_id && (
          <Detail label={t('nav.requests')}>
            <Link to={`/requests/${wo.request_id}`} className="underline-offset-4 hover:underline">
              {t('wo.open_request')}
            </Link>
          </Detail>
        )}
      </dl>

      <Checklist woId={wo.id} mayPlan={mayPlan} mayExecute={mayExecute} timeZone={timeZone} />
      <PhotoGallery woId={wo.id} events={events.data} timeZone={timeZone} mayAdd={mayExecute} />
      <LaborSection woId={wo.id} events={events.data} timeZone={timeZone} mayLog={mayExecute} />
      <WorkOrderPartsPanel wo={wo} timeZone={timeZone} mayUse={mayExecute} />
      <WoAlerts woId={wo.id} timeZone={timeZone} />
      <FollowUps woId={wo.id} />
      <Timeline woId={wo.id} events={events.data} timeZone={timeZone} mayAddNote={mayExecute} />

      {dialog === 'edit' && (
        <WorkOrderFormDialog
          workOrder={wo}
          asset={
            wo.asset_id && wo.asset_code
              ? { id: wo.asset_id, code: wo.asset_code, name: wo.asset_name ?? '' }
              : null
          }
          assigneeName={wo.assignee_name}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'complete' && (
        <CompleteDialog
          wo={wo}
          events={events.data ?? []}
          checklist={checklist.data ?? []}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'follow_up' && (
        <WorkOrderFormDialog
          workOrder={null}
          followUpOf={wo}
          asset={
            wo.asset_id && wo.asset_code
              ? { id: wo.asset_id, code: wo.asset_code, name: wo.asset_name ?? '' }
              : null
          }
          onClose={() => setDialog(null)}
          onCreated={(created) => navigate(`/work-orders/${created.id}`)}
        />
      )}
      {dialog !== null && dialog !== 'edit' && dialog !== 'complete' && dialog !== 'follow_up' && (
        <ReasonDialog
          wo={wo}
          transition={dialog}
          intro={
            dialog === 'verify' && completion
              ? t('wo.verify_intro', { name: completion.user_name })
              : null
          }
          onClose={() => setDialog(null)}
        />
      )}
    </section>
  );
}

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="mt-1">{children}</dd>
    </div>
  );
}

/** Hold (reason code, optional note), reopen and cancel (reason required). */
export function ReasonDialog({
  wo,
  transition,
  intro = null,
  onClose,
  submit: send,
}: {
  wo: WorkOrderListItem;
  transition: WoTransitionName;
  /** A sentence shown above the form (e.g. who completed the work, before verifying). */
  intro?: string | null;
  onClose: () => void;
  /** Sends the transition body; the online route by default, the outbox offline (B-83). */
  submit?: (
    body: { op_id: string; transition: WoTransitionName } & Record<string, unknown>,
  ) => Promise<unknown>;
}) {
  const queryClient = useQueryClient();
  const [opId] = useState(newId);
  const [holdReason, setHoldReason] = useState<WoHoldReason | ''>('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const rule = WO_TRANSITIONS[transition].reason;
  const action = t(TRANSITION_LABEL[transition]);
  const save = useMutation({
    // Through the outbox it is saved on the device, so it must not wait for a network (B-83).
    networkMode: send ? 'always' : 'online',
    mutationFn: () => {
      const body = {
        op_id: opId,
        transition,
        ...(holdReason ? { hold_reason: holdReason } : {}),
        ...(reason.trim() ? { reason } : {}),
      };
      return send ? send(body) : api(`/work-orders/${wo.id}/transition`, { method: 'POST', body });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: WO_KEY });
      onClose();
    },
    onError: (err) => {
      setError(transitionError(err));
      void queryClient.invalidateQueries({ queryKey: WO_KEY });
    },
  });
  const ready =
    !save.isPending &&
    (rule !== 'hold' || holdReason !== '') &&
    (rule !== 'text' || reason.trim() !== '');

  function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    save.mutate();
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogTitle>
          {t('wo.transition_title', { action, number: woNumber(wo.number) })}
        </DialogTitle>
        <DialogDescription className="sr-only">{wo.title}</DialogDescription>
        <form className="grid gap-4" onSubmit={submit} noValidate>
          {intro && <p className="text-sm">{intro}</p>}
          {rule === 'hold' && (
            <fieldset className="grid gap-1">
              <legend className="mb-1 text-sm font-medium">{t('wo.hold_reason')}</legend>
              {WO_HOLD_REASONS.map((r) => (
                <label key={r} className="flex min-h-11 items-center gap-3 text-sm">
                  <input
                    type="radio"
                    name="hold-reason"
                    className="size-4"
                    checked={holdReason === r}
                    onChange={() => setHoldReason(r)}
                  />
                  {t(HOLD_REASON_LABEL[r])}
                </label>
              ))}
            </fieldset>
          )}
          <div className="grid gap-2">
            <Label htmlFor="wo-reason">
              {rule === 'text' ? t('wo.reason') : t('wo.note_optional')}
            </Label>
            <textarea
              id="wo-reason"
              value={reason}
              maxLength={2000}
              rows={3}
              onChange={(e) => setReason(e.target.value)}
              className={TEXTAREA_CLASS}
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
            <Button type="submit" disabled={!ready}>
              {save.isPending ? t('common.saving') : action}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function useChecklist(woId: string) {
  return useQuery({
    queryKey: [...WO_KEY, woId, 'checklist'],
    queryFn: () => api<ChecklistItem[]>(`/work-orders/${woId}/checklist`),
  });
}

/** Results recorded with one tap; `value` has its own field (B-04). */
export const TAP_RESULTS = ['ok', 'not_ok', 'n_a'] as const satisfies ChecklistResult[];

export const RESULT_LABEL: Record<
  (typeof TAP_RESULTS)[number],
  'wo.result.ok' | 'wo.result.not_ok' | 'wo.result.n_a'
> = {
  ok: 'wo.result.ok',
  not_ok: 'wo.result.not_ok',
  n_a: 'wo.result.n_a',
};

/** A result as text: "OK", "Not OK", "N/A" or the value. */
function resultText(result: ChecklistResult, value: number | null): string {
  if (result === 'value') return value === null ? '' : formatNumber(value);
  return t(RESULT_LABEL[result]);
}

/**
 * The checklist: shown to staff; steps added, ordered and marked required by planners; results
 * recorded by those who execute the work.
 */
function Checklist({
  woId,
  mayPlan,
  mayExecute,
  timeZone,
}: {
  woId: string;
  mayPlan: boolean;
  mayExecute: boolean;
  timeZone: string;
}) {
  const queryClient = useQueryClient();
  const key = [...WO_KEY, woId, 'checklist'];
  const items = useChecklist(woId);
  const [values, setValues] = useState<Record<string, string>>({});
  const [label, setLabel] = useState('');
  const [required, setRequired] = useState(false);
  const [opId, setOpId] = useState(newId);
  const [error, setError] = useState<string | null>(null);
  const onError = (err: unknown) => {
    setError(transitionError(err));
    void queryClient.invalidateQueries({ queryKey: key });
  };
  const refresh = () => void queryClient.invalidateQueries({ queryKey: key });

  const add = useMutation({
    mutationFn: () =>
      api(`/work-orders/${woId}/checklist`, {
        method: 'POST',
        body: { op_id: opId, label, is_required: required },
      }),
    onSuccess: () => {
      setLabel('');
      setRequired(false);
      setOpId(newId());
      refresh();
    },
    onError,
  });
  const toggle = useMutation({
    mutationFn: (item: ChecklistItem) =>
      api(`/work-orders/${woId}/checklist/${item.id}`, {
        method: 'PATCH',
        body: { is_required: !item.is_required },
      }),
    onSuccess: refresh,
    onError,
  });
  const reorder = useMutation({
    mutationFn: (ids: string[]) =>
      api(`/work-orders/${woId}/checklist/order`, { method: 'POST', body: { item_ids: ids } }),
    onSuccess: refresh,
    onError,
  });
  const record = useMutation({
    mutationFn: (input: { itemId: string; result: ChecklistResult; value?: number }) =>
      api(`/work-orders/${woId}/checklist/${input.itemId}/result`, {
        method: 'POST',
        body: {
          op_id: newId(),
          result: input.result,
          ...(input.value !== undefined ? { value: input.value } : {}),
        },
      }),
    onSuccess: (_data, input) => {
      if (input.result === 'value') setValues((v) => ({ ...v, [input.itemId]: '' }));
      refresh();
      void queryClient.invalidateQueries({ queryKey: [...WO_KEY, woId, 'events'] });
    },
    onError,
  });

  const list = items.data ?? [];
  const requiredSteps = list.filter((i) => i.is_required);
  const requiredDone = requiredSteps.filter((i) => i.result !== null).length;
  function move(index: number, by: -1 | 1) {
    const ids = list.map((i) => i.id);
    const [moved] = ids.splice(index, 1);
    if (moved === undefined) return;
    ids.splice(index + by, 0, moved);
    setError(null);
    reorder.mutate(ids);
  }

  return (
    <section className="mt-8">
      <h2 className="text-lg font-semibold">{t('wo.checklist')}</h2>
      {requiredSteps.length > 0 && (
        <p className="mt-1 text-sm text-muted-foreground">
          {t('wo.checklist_progress', { done: requiredDone, total: requiredSteps.length })}
        </p>
      )}
      {list.length === 0 ? (
        <p className="mt-2 text-muted-foreground">{t('wo.checklist_empty')}</p>
      ) : (
        <ol className="mt-3 grid gap-2">
          {list.map((item, index) => (
            <li key={item.id} className="flex flex-wrap items-center gap-3 rounded-md border p-2">
              <span className="flex-1">
                {item.label}
                {item.is_required && !mayPlan && (
                  <span className="ml-2 text-xs text-muted-foreground">
                    ({t('wo.checklist_required')})
                  </span>
                )}
              </span>
              {mayPlan && (
                <>
                  <label className="flex min-h-11 items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      className="size-4"
                      checked={item.is_required}
                      onChange={() => toggle.mutate(item)}
                      aria-label={t('wo.checklist_required_for', { label: item.label })}
                    />
                    {t('wo.checklist_required')}
                  </label>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={index === 0 || reorder.isPending}
                    onClick={() => move(index, -1)}
                    aria-label={t('wo.checklist_up', { label: item.label })}
                  >
                    ↑
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={index === list.length - 1 || reorder.isPending}
                    onClick={() => move(index, 1)}
                    aria-label={t('wo.checklist_down', { label: item.label })}
                  >
                    ↓
                  </Button>
                </>
              )}
              <div className="flex w-full flex-wrap items-center gap-2">
                {item.result !== null && (
                  <p className="text-sm">
                    <span className="font-medium">{resultText(item.result, item.value)}</span>
                    {item.result_by_name && item.result_at && (
                      <span className="text-muted-foreground">
                        {' '}
                        · {item.result_by_name} · {formatInstant(item.result_at, timeZone)}
                      </span>
                    )}
                  </p>
                )}
                {mayExecute && (
                  <div className="flex w-full flex-wrap items-center gap-2">
                    {TAP_RESULTS.map((result) => (
                      <Button
                        key={result}
                        type="button"
                        size="sm"
                        variant={item.result === result ? 'default' : 'outline'}
                        aria-pressed={item.result === result}
                        aria-label={t('wo.result_for', {
                          result: t(RESULT_LABEL[result]),
                          label: item.label,
                        })}
                        disabled={record.isPending}
                        onClick={() => {
                          setError(null);
                          record.mutate({ itemId: item.id, result });
                        }}
                        className="min-h-11 min-w-16"
                      >
                        {t(RESULT_LABEL[result])}
                      </Button>
                    ))}
                    <form
                      className="flex items-center gap-2"
                      onSubmit={(event) => {
                        event.preventDefault();
                        setError(null);
                        record.mutate({
                          itemId: item.id,
                          result: 'value',
                          value: Number(values[item.id]),
                        });
                      }}
                    >
                      <Input
                        type="number"
                        inputMode="decimal"
                        step="any"
                        className="w-28"
                        aria-label={t('wo.result_value_for', { label: item.label })}
                        value={values[item.id] ?? ''}
                        onChange={(e) => setValues((v) => ({ ...v, [item.id]: e.target.value }))}
                      />
                      <Button
                        type="submit"
                        size="sm"
                        variant="outline"
                        className="min-h-11"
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
                  </div>
                )}
              </div>
            </li>
          ))}
        </ol>
      )}
      {mayPlan && (
        <form
          className="mt-3 flex flex-wrap items-end gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            setError(null);
            add.mutate();
          }}
        >
          <div className="grid flex-1 gap-2">
            <Label htmlFor="wo-checklist-new">{t('wo.checklist_label')}</Label>
            <Input
              id="wo-checklist-new"
              value={label}
              maxLength={500}
              onChange={(e) => setLabel(e.target.value)}
            />
          </div>
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="size-4"
              checked={required}
              onChange={(e) => setRequired(e.target.checked)}
            />
            {t('wo.checklist_required')}
          </label>
          <Button type="submit" variant="outline" disabled={label.trim() === '' || add.isPending}>
            {t('wo.checklist_add')}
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

/** Everything that happened, oldest first; a note form for those who execute the work. */
function Timeline({
  woId,
  events,
  timeZone,
  mayAddNote,
}: {
  woId: string;
  events: WoEvent[] | undefined;
  timeZone: string;
  mayAddNote: boolean;
}) {
  const queryClient = useQueryClient();
  const checklist = useChecklist(woId);
  const laborCategories = useLaborCategories();
  const [body, setBody] = useState('');
  const [opId, setOpId] = useState(newId);
  const [error, setError] = useState<string | null>(null);
  const add = useMutation({
    mutationFn: () =>
      api(`/work-orders/${woId}/notes`, { method: 'POST', body: { op_id: opId, body } }),
    onSuccess: () => {
      setBody('');
      setOpId(newId());
      void queryClient.invalidateQueries({ queryKey: [...WO_KEY, woId, 'events'] });
    },
    onError: (err) => setError(transitionError(err)),
  });

  return (
    <section className="mt-8">
      <h2 className="text-lg font-semibold">{t('wo.timeline')}</h2>
      {(events ?? []).length === 0 ? (
        <p className="mt-2 text-muted-foreground">{t('wo.timeline_empty')}</p>
      ) : (
        <ol className="mt-3 grid gap-3">
          {(events ?? []).map((e) => (
            <li key={e.id} className="border-l-2 pl-3">
              <p className="text-sm text-muted-foreground">
                {formatInstant(e.occurred_at, timeZone)} · {e.user_name}
              </p>
              {e.event_type === 'status_change' && e.from_status && e.to_status && (
                <p className="font-medium">
                  {t('wo.event.status', {
                    from: t(WO_STATUS_LABEL[e.from_status]),
                    to: statusLabel(e.to_status, e.hold_reason),
                  })}
                  {e.hold_reason && (
                    <span className="font-normal"> · {t(HOLD_REASON_LABEL[e.hold_reason])}</span>
                  )}
                </p>
              )}
              {e.event_type === 'photo' && <p className="font-medium">{t('wo.event.photo')}</p>}
              {e.event_type === 'labor' && e.minutes !== null && (
                <p className="font-medium">
                  {t('wo.event.labor', { time: formatMinutes(e.minutes) })}
                  {e.labor_category_id && (
                    <span className="font-normal">
                      {' '}
                      ·{' '}
                      {laborCategories.data?.items.find((c) => c.id === e.labor_category_id)
                        ?.label ?? ''}
                    </span>
                  )}
                </p>
              )}
              {e.event_type === 'checklist_result' && e.result !== null && (
                <p className="font-medium">
                  {t('wo.event.checklist_result', {
                    label: checklist.data?.find((i) => i.id === e.checklist_item_id)?.label ?? '',
                    result: resultText(e.result, e.value),
                  })}
                </p>
              )}
              {e.body && <p className="whitespace-pre-wrap">{e.body}</p>}
            </li>
          ))}
        </ol>
      )}
      {mayAddNote && (
        <form
          className="mt-4 grid gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            setError(null);
            add.mutate();
          }}
        >
          <Label htmlFor="wo-note">{t('wo.note_label')}</Label>
          <textarea
            id="wo-note"
            value={body}
            maxLength={4000}
            rows={3}
            onChange={(e) => setBody(e.target.value)}
            className={TEXTAREA_CLASS}
          />
          <div>
            <Button type="submit" variant="outline" disabled={body.trim() === '' || add.isPending}>
              {t('wo.note_add')}
            </Button>
          </div>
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

/** The follow-up work orders of a WO (B-53), shown when there are any. */
function FollowUps({ woId }: { woId: string }) {
  const followUps = useQuery({
    queryKey: [...WO_KEY, woId, 'follow-ups'],
    queryFn: () =>
      api<ListResponse<WorkOrderListItem>>(
        `/work-orders?parent_wo_id=${woId}&sort=number&limit=100`,
      ),
  });
  const items = followUps.data?.items ?? [];
  if (items.length === 0) return null;
  return (
    <section className="mt-8">
      <h2 className="text-lg font-semibold">{t('wo.follow_ups')}</h2>
      <ul className="mt-3 grid gap-2">
        {items.map((f) => (
          <li key={f.id} className="flex flex-wrap items-center gap-2">
            <Link
              to={`/work-orders/${f.id}`}
              className="font-medium underline-offset-4 hover:underline"
            >
              {woNumber(f.number)}
            </Link>
            <span>{f.title}</span>
            <WoStatusBadge status={f.status} holdReason={f.hold_reason} />
          </li>
        ))}
      </ul>
    </section>
  );
}
