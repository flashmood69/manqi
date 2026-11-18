// /my-work/:id: the technician's execute screen (PRD MOB-05, DECISIONS B-77). One column for a
// phone held in one hand: what the work is, the checklist, a note with quick phrases, labor with
// one-tap minutes, parts and photos, and the next status step in a bar at the bottom within
// thumb reach. Those who may not execute the work order (or when it is closed) get the full
// page /work-orders/:id instead. Everything shown is read from the offline store (ARCHITECTURE
// §10, B-82), online or not; saving still goes to the API, after which the package is pulled
// again (Providers.tsx).

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Link, Navigate, useParams } from 'react-router';
import { can } from '../../../shared/domain/permissions.ts';
import {
  availableTransitions,
  DEFAULT_WORK_ORDER_SETTINGS,
  type WoTransitionName,
} from '../../../shared/domain/workorder.ts';
import { t } from '../../../shared/i18n/index.ts';
import { newId } from '../../../shared/ids.ts';
import { type WorkOrderListItem, woNumber } from '../../../shared/schemas/work-orders.ts';
import { Button } from '../../components/ui/button.tsx';
import { todayIn } from '../../lib/calendar.ts';
import { formatDay, formatInstant } from '../../lib/format.ts';
import type { LocalPackage } from '../../offline/overlay.ts';
import { queuedTransition, useQueueOp } from '../../offline/useQueueOp.ts';
import { useSyncStatus, useWorkPackage } from '../../offline/useWorkPackage.ts';
import { useSession } from '../../session.tsx';
import { CompleteDialog } from '../workorders/CompleteDialog.tsx';
import { PRIORITY_LABEL, TRANSITION_LABEL, WoStatusBadge } from '../workorders/common.tsx';
import { PhotoGallery } from '../workorders/PhotoGallery.tsx';
import { ReasonDialog, transitionError } from '../workorders/WorkOrderDetailPage.tsx';
import { QuickLabor } from './QuickLabor.tsx';
import { QuickNote } from './QuickNote.tsx';
import { appendPhrase } from './quick.ts';
import { TechChecklist } from './TechChecklist.tsx';
import { TechParts } from './TechParts.tsx';

/** The status steps of this screen; verify, reopen and cancel stay on the full page. */
const FIELD_TRANSITIONS = ['start', 'resume', 'hold', 'complete'] as const;
type FieldTransition = (typeof FIELD_TRANSITIONS)[number];

function isFieldTransition(name: WoTransitionName): name is FieldTransition {
  return (FIELD_TRANSITIONS as readonly string[]).includes(name);
}

export function ExecutePage() {
  const { id = '' } = useParams();
  const work = useWorkPackage();
  const sync = useSyncStatus();
  // Completed here: finished work leaves the work package, so the screen keeps what it showed.
  const [completed, setCompleted] = useState<{ wo: WorkOrderListItem; at: string } | null>(null);

  if (completed?.wo.id === id) {
    return <Completed wo={completed.wo} at={completed.at} sites={work.data?.pkg?.sites ?? []} />;
  }
  const pkg = work.data?.pkg ?? null;
  // Nothing stored yet and the first sync still running: wait for it.
  if (work.isPending || (pkg === null && sync.running && !sync.settled)) {
    return <p className="p-4 text-muted-foreground">{t('common.loading')}</p>;
  }
  if (work.isError || pkg === null) {
    return (
      <section className="mx-auto max-w-xl p-4">
        <h1 className="text-xl font-semibold">
          {work.isError ? t('common.load_error') : t('offline.not_on_device')}
        </h1>
        <Button asChild variant="outline" className="mt-4 h-12">
          <Link to="/my-work">{t('tech.back')}</Link>
        </Button>
      </section>
    );
  }
  // Not in the user's work package (not theirs, or no longer open): the full page decides.
  const wo = pkg.work_orders.find((w) => w.id === id);
  if (!wo) return <Navigate to={`/work-orders/${id}`} replace />;
  return (
    <Execute
      wo={wo}
      pkg={pkg}
      onCompleted={() => setCompleted({ wo, at: new Date().toISOString() })}
    />
  );
}

/** After completing: who completed it and when, and the way back (B-77). */
function Completed({
  wo,
  at,
  sites,
}: {
  wo: WorkOrderListItem;
  at: string;
  sites: LocalPackage['sites'];
}) {
  const { user } = useSession();
  const timeZone = sites.find((s) => s.id === wo.site_id)?.time_zone ?? 'UTC';
  return (
    <section className="mx-auto max-w-xl p-4">
      <p className="text-sm text-muted-foreground">{woNumber(wo.number)}</p>
      <h1 className="text-xl font-semibold">{wo.title}</h1>
      <p role="status" className="mt-4 rounded-md border p-3">
        {t('wo.completed_by', { name: user.name, time: formatInstant(at, timeZone) })}
        <Link to="/my-work" className="mt-2 block font-medium underline underline-offset-4">
          {t('tech.back')}
        </Link>
      </p>
      <p className="mt-4">
        <Link
          to={`/work-orders/${wo.id}`}
          className="inline-flex min-h-11 items-center underline underline-offset-4"
        >
          {t('tech.full_details')}
        </Link>
      </p>
    </section>
  );
}

function Execute({
  wo,
  pkg,
  onCompleted,
}: {
  wo: WorkOrderListItem;
  pkg: LocalPackage;
  onCompleted: () => void;
}) {
  const { user } = useSession();
  const _queryClient = useQueryClient();
  const events = { data: pkg.events.filter((e) => e.wo_id === wo.id) };
  const checklist = { data: pkg.checklist_items.filter((i) => i.wo_id === wo.id) };
  const laborCategories = pkg.lookups.filter((l) => l.category === 'labor_category');
  const linkedParts = pkg.asset_parts.filter((p) => p.asset_id === wo.asset_id);
  const partsUsed = pkg.part_movements.filter((m) => m.wo_id === wo.id);
  const [dialog, setDialog] = useState<'hold' | 'complete' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [expanded, setExpanded] = useState(false);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  // One op_id per step until it is saved, so a retry never records it twice.
  const [stepOp, setStepOp] = useState(newId);

  const queue = useQueueOp();
  const sendTransition = queuedTransition(queue, wo.id);
  const step = useMutation({
    mutationFn: (transition: 'start' | 'resume') =>
      queue({ opId: stepOp, type: transition, woId: wo.id, payload: {} }),
    // Saved on the device (B-83): the outbox works without a network.
    networkMode: 'always',
    onSuccess: () => setStepOp(newId()),
    onError: (err) => setError(transitionError(err)),
  });

  const closed = wo.status === 'verified' || wo.status === 'cancelled';
  const mayExecute =
    !closed &&
    can(user, 'work_orders.execute', { site_id: wo.site_id, assignee_id: wo.assignee_id });
  if (!mayExecute) return <Navigate to={`/work-orders/${wo.id}`} replace />;

  const site = pkg.sites.find((s) => s.id === wo.site_id);
  const timeZone = site?.time_zone ?? 'UTC';
  const overdue = wo.due_on !== null && wo.due_on < todayIn(timeZone);
  const completion = [...(events.data ?? [])].reverse().find((e) => e.to_status === 'completed');
  const actions = availableTransitions(
    user,
    {
      site_id: wo.site_id,
      status: wo.status,
      assignee_id: wo.assignee_id,
      completed_by: completion?.user_id ?? null,
    },
    DEFAULT_WORK_ORDER_SETTINGS,
  ).filter(isFieldTransition);
  // The big button is the next step forward; hold is the smaller one beside it.
  const primary = actions.find((a) => a !== 'hold') ?? null;
  const secondary = actions.filter((a) => a !== primary);

  function act(transition: FieldTransition) {
    setError(null);
    if (transition === 'hold' || transition === 'complete') setDialog(transition);
    else step.mutate(transition);
  }

  function noteNotOk(label: string) {
    setNote((text) => appendPhrase(text, t('tech.not_ok_note', { label })));
    noteRef.current?.focus();
  }

  return (
    <section className="mx-auto max-w-xl p-4 pb-28">
      <Link
        to="/my-work"
        className="inline-flex min-h-11 items-center text-sm text-muted-foreground"
      >
        ← {t('tech.back')}
      </Link>
      <p className="text-sm text-muted-foreground">{woNumber(wo.number)}</p>
      <h1 className="text-xl font-semibold">{wo.title}</h1>
      <p className="mt-2 flex flex-wrap items-center gap-2 text-sm">
        <WoStatusBadge status={wo.status} holdReason={wo.hold_reason} />
        <span>{t(PRIORITY_LABEL[wo.priority])}</span>
        {wo.due_on && (
          <span className={overdue ? 'font-medium text-destructive' : 'text-muted-foreground'}>
            {overdue ? t('tech.overdue') : t('wo.field.due')}: {formatDay(wo.due_on)}
          </span>
        )}
      </p>
      {wo.asset_id && wo.asset_code && (
        <p className="mt-2">
          <Link
            to={`/assets/${wo.asset_id}`}
            className="inline-flex min-h-11 items-center underline underline-offset-4"
          >
            {wo.asset_code} · {wo.asset_name}
          </Link>
        </p>
      )}
      {wo.description && (
        <div className="mt-2">
          <p className={expanded ? 'whitespace-pre-wrap' : 'line-clamp-3 whitespace-pre-wrap'}>
            {wo.description}
          </p>
          <button
            type="button"
            className="min-h-11 text-sm underline underline-offset-4"
            aria-expanded={expanded}
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded ? t('tech.show_less') : t('tech.show_more')}
          </button>
        </div>
      )}
      <TechChecklist woId={wo.id} items={checklist.data} onNotOk={noteNotOk} />
      <QuickNote woId={wo.id} text={note} setText={setNote} textareaRef={noteRef} />
      <QuickLabor
        woId={wo.id}
        events={events.data}
        userId={user.id}
        working={wo.status === 'in_progress'}
        categories={laborCategories}
      />
      <TechParts wo={wo} used={partsUsed} linked={linkedParts} catalog={pkg.parts} />
      <PhotoGallery
        woId={wo.id}
        events={events.data}
        timeZone={timeZone}
        mayAdd
        save={(photo) =>
          queue({
            opId: photo.opId,
            type: 'attach_photo',
            woId: wo.id,
            payload: { file_id: photo.fileId },
            photo: { file_id: photo.fileId, blob: photo.blob },
          })
        }
        pendingIds={pkg.pending_ids}
      />

      <p className="mt-8">
        <Link
          to={`/work-orders/${wo.id}`}
          className="inline-flex min-h-11 items-center underline underline-offset-4"
        >
          {t('tech.full_details')}
        </Link>
      </p>

      {actions.length > 0 && (
        <div
          role="toolbar"
          aria-label={t('tech.actions')}
          className="fixed inset-x-0 bottom-[calc(4rem+env(safe-area-inset-bottom))] z-30 border-t bg-background p-3 md:bottom-0 md:left-64"
        >
          {error && (
            <p role="alert" className="mx-auto mb-2 max-w-xl text-sm text-destructive">
              {error}
            </p>
          )}
          <div className="mx-auto flex max-w-xl gap-3">
            {secondary.map((transition) => (
              <Button
                key={transition}
                variant="outline"
                className="h-12 flex-1 text-base"
                disabled={step.isPending}
                onClick={() => act(transition)}
              >
                {t(TRANSITION_LABEL[transition])}
              </Button>
            ))}
            {primary && (
              <Button
                className="h-12 flex-[2] text-base"
                disabled={step.isPending}
                onClick={() => act(primary)}
              >
                {step.isPending ? t('common.saving') : t(TRANSITION_LABEL[primary])}
              </Button>
            )}
          </div>
        </div>
      )}

      {dialog === 'hold' && (
        <ReasonDialog
          wo={wo}
          transition="hold"
          onClose={() => setDialog(null)}
          submit={sendTransition}
        />
      )}
      {dialog === 'complete' && (
        <CompleteDialog
          wo={wo}
          events={events.data ?? []}
          checklist={checklist.data ?? []}
          lookups={pkg.lookups}
          onClose={() => setDialog(null)}
          onCompleted={onCompleted}
          submit={sendTransition}
        />
      )}
    </section>
  );
}
