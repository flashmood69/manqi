// Create a work order, or edit, assign, prioritize and plan one (PRD WO-01, WO-02, DECISIONS
// B-03, B-40). Technicians create corrective work without the planning fields; Managers and
// Admins of the site see everything. A follow-up (B-53) is created in its parent's site, with
// the parent's asset and category and a "Follow-up:" title prefilled.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { can } from '../../../shared/domain/permissions.ts';
import { t } from '../../../shared/i18n/index.ts';
import { newId } from '../../../shared/ids.ts';
import type { ListResponse } from '../../../shared/schemas/common.ts';
import {
  WO_KINDS,
  WO_PRIORITIES,
  type WoKind,
  type WoPriority,
  type WorkOrder,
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
import { useSession } from '../../session.tsx';
import { SELECT_CLASS, useSites } from '../assets/common.tsx';
import { useWorkCategories } from '../requests/common.tsx';
import { KIND_LABEL, PRIORITY_LABEL, useAssignees, WO_KEY } from './common.tsx';

type AssetChoice = { id: string; code: string; name: string };

const TEXTAREA_CLASS = 'rounded-md border bg-background px-3 py-2 text-base md:text-sm';

/** The asset of the WO: shown with a Remove button, or a search of the site's assets. */
function AssetField({
  siteId,
  asset,
  onChange,
}: {
  siteId: string;
  asset: AssetChoice | null;
  onChange: (asset: AssetChoice | null) => void;
}) {
  const [search, setSearch] = useState('');
  const found = useQuery({
    queryKey: ['assets', 'wo-search', siteId, search],
    queryFn: () =>
      api<ListResponse<AssetChoice>>(
        `/assets?site_id=${siteId}&q=${encodeURIComponent(search)}&limit=10`,
      ),
    enabled: siteId !== '' && search.trim().length >= 2 && asset === null,
  });
  if (asset) {
    return (
      <div className="grid gap-2">
        <p className="text-sm font-medium">{t('wo.field.asset')}</p>
        <div className="flex flex-wrap items-center gap-3">
          <span>
            <span className="font-medium">{asset.code}</span> · {asset.name}
          </span>
          <Button type="button" variant="outline" size="sm" onClick={() => onChange(null)}>
            {t('wo.asset_clear')}
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div className="grid gap-2">
      <Label htmlFor="wo-asset-search">{t('wo.field.asset')}</Label>
      <Input
        id="wo-asset-search"
        type="search"
        value={search}
        disabled={siteId === ''}
        onChange={(e) => setSearch(e.target.value)}
        aria-label={t('wo.asset_search')}
      />
      {found.data &&
        (found.data.items.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('wo.asset_none')}</p>
        ) : (
          <ul className="grid gap-1">
            {found.data.items.map((a) => (
              <li key={a.id}>
                <Button
                  type="button"
                  variant="ghost"
                  className="h-auto min-h-11 w-full justify-start text-left"
                  aria-label={t('wo.asset_pick', { code: a.code, name: a.name })}
                  onClick={() => {
                    onChange(a);
                    setSearch('');
                  }}
                >
                  <span className="font-medium">{a.code}</span>&nbsp;· {a.name}
                </Button>
              </li>
            ))}
          </ul>
        ))}
    </div>
  );
}

/** "Follow-up: <title>", at most 80 characters (B-53). */
export function followUpTitle(title: string): string {
  const full = t('wo.follow_up_title', { title });
  return full.length <= 80 ? full : `${full.slice(0, 79)}…`;
}

/**
 * `workOrder` null: a new work order (a follow-up of `followUpOf` when given); otherwise the
 * edit form of that WO (with its current asset as `asset`).
 */
export function WorkOrderFormDialog({
  workOrder,
  followUpOf = null,
  asset: initialAsset = null,
  assigneeName = null,
  onClose,
  onCreated,
}: {
  workOrder: WorkOrder | null;
  followUpOf?: WorkOrder | null;
  asset?: AssetChoice | null;
  /** Name of the current assignee, shown even when they can no longer be chosen. */
  assigneeName?: string | null;
  onClose: () => void;
  onCreated?: (wo: WorkOrder) => void;
}) {
  const { user } = useSession();
  const queryClient = useQueryClient();
  const sites = useSites();
  const categories = useWorkCategories();
  const [opId] = useState(newId);
  const activeSites = (sites.data?.items ?? []).filter(
    (s) =>
      s.archived_at === null &&
      can(user, 'work_orders.create', { site_id: s.id, wo_kind: 'corrective' }),
  );
  const [chosenSite, setChosenSite] = useState(workOrder?.site_id ?? followUpOf?.site_id ?? '');
  const siteId = chosenSite || (activeSites.length === 1 ? (activeSites[0]?.id ?? '') : '');
  const mayPlan = siteId !== '' && can(user, 'work_orders.plan', { site_id: siteId });
  const assignees = useAssignees(siteId, mayPlan);

  const [form, setForm] = useState({
    title: workOrder?.title ?? (followUpOf ? followUpTitle(followUpOf.title) : ''),
    description: workOrder?.description ?? '',
    kind: (workOrder?.kind ?? 'corrective') as WoKind,
    category_id: workOrder?.category_id ?? followUpOf?.category_id ?? '',
    priority: (workOrder?.priority ?? 'medium') as WoPriority,
    assignee_id: workOrder?.assignee_id ?? '',
    planned_start_on: workOrder?.planned_start_on ?? '',
    due_on: workOrder?.due_on ?? '',
    estimated_minutes: workOrder?.estimated_minutes?.toString() ?? '',
  });
  const [asset, setAsset] = useState<AssetChoice | null>(initialAsset);
  const [error, setError] = useState<string | null>(null);

  const activeCategories = (categories.data?.items ?? []).filter(
    (c) => c.archived_at === null || c.id === workOrder?.category_id,
  );

  /** The fields as the API takes them: empty means none. */
  function values() {
    const minutes = form.estimated_minutes.trim();
    return {
      title: form.title,
      description: form.description,
      asset_id: asset?.id ?? null,
      category_id: form.category_id || null,
      ...(mayPlan
        ? {
            priority: form.priority,
            assignee_id: form.assignee_id || null,
            planned_start_on: form.planned_start_on || null,
            due_on: form.due_on || null,
            estimated_minutes: minutes === '' ? null : Number(minutes),
          }
        : {}),
    };
  }

  const save = useMutation({
    mutationFn: () => {
      if (!workOrder) {
        return api<WorkOrder>('/work-orders', {
          method: 'POST',
          body: {
            op_id: opId,
            site_id: siteId,
            kind: form.kind,
            ...values(),
            ...(followUpOf ? { parent_wo_id: followUpOf.id } : {}),
          },
        });
      }
      // Only what changed, so an edit does not overwrite fields it did not touch.
      const next = values();
      const changes = Object.fromEntries(
        Object.entries(next).filter(([key, value]) => workOrder[key as keyof WorkOrder] !== value),
      );
      return api<WorkOrder>(`/work-orders/${workOrder.id}`, {
        method: 'PATCH',
        body: { version: workOrder.version, ...changes },
      });
    },
    onSuccess: (wo) => {
      void queryClient.invalidateQueries({ queryKey: WO_KEY });
      onCreated?.(wo);
      onClose();
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === 'VERSION_CONFLICT') {
        void queryClient.invalidateQueries({ queryKey: WO_KEY });
      }
      setError(
        err instanceof ApiError && err.code === 'WO_CLOSED'
          ? t('wo.error.closed')
          : saveErrorMessage(err, t('common.error.generic')),
      );
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    save.mutate();
  }

  const set = (key: keyof typeof form) => (value: string) => setForm({ ...form, [key]: value });
  const ready = siteId !== '' && form.title.trim() !== '' && !save.isPending;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogTitle>
          {workOrder
            ? t('wo.edit_title', { number: woNumber(workOrder.number) })
            : followUpOf
              ? t('wo.follow_up_new', { number: woNumber(followUpOf.number) })
              : t('wo.new')}
        </DialogTitle>
        <DialogDescription className="sr-only">{t('wo.title')}</DialogDescription>
        <form className="grid gap-4" onSubmit={submit} noValidate>
          {!workOrder && !followUpOf && activeSites.length > 1 && (
            <div className="grid gap-2">
              <Label htmlFor="wo-site">{t('wo.field.site')}</Label>
              <select
                id="wo-site"
                className={SELECT_CLASS}
                value={siteId}
                onChange={(e) => {
                  setChosenSite(e.target.value);
                  setAsset(null);
                  setForm({ ...form, assignee_id: '' });
                }}
              >
                <option value="">—</option>
                {activeSites.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.code} · {s.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="grid gap-2">
            <Label htmlFor="wo-title">{t('wo.field.title')}</Label>
            <Input
              id="wo-title"
              value={form.title}
              maxLength={200}
              onChange={(e) => set('title')(e.target.value)}
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="wo-description">{t('wo.field.description')}</Label>
            <textarea
              id="wo-description"
              value={form.description}
              maxLength={4000}
              rows={4}
              onChange={(e) => set('description')(e.target.value)}
              className={TEXTAREA_CLASS}
            />
          </div>
          {!workOrder && mayPlan && (
            <div className="grid gap-2">
              <Label htmlFor="wo-kind">{t('wo.field.kind')}</Label>
              <select
                id="wo-kind"
                className={SELECT_CLASS}
                value={form.kind}
                onChange={(e) => set('kind')(e.target.value)}
              >
                {WO_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {t(KIND_LABEL[k])}
                  </option>
                ))}
              </select>
            </div>
          )}
          <AssetField siteId={siteId} asset={asset} onChange={setAsset} />
          {activeCategories.length > 0 && (
            <div className="grid gap-2">
              <Label htmlFor="wo-category">{t('wo.field.category')}</Label>
              <select
                id="wo-category"
                className={SELECT_CLASS}
                value={form.category_id}
                onChange={(e) => set('category_id')(e.target.value)}
              >
                <option value="">{t('wo.none')}</option>
                {activeCategories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>
          )}
          {mayPlan && (
            <fieldset className="grid gap-4 sm:grid-cols-2">
              <div className="grid gap-2">
                <Label htmlFor="wo-priority">{t('wo.field.priority')}</Label>
                <select
                  id="wo-priority"
                  className={SELECT_CLASS}
                  value={form.priority}
                  onChange={(e) => set('priority')(e.target.value)}
                >
                  {WO_PRIORITIES.map((p) => (
                    <option key={p} value={p}>
                      {t(PRIORITY_LABEL[p])}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid gap-2">
                <Label htmlFor="wo-assignee">{t('wo.field.assignee')}</Label>
                <select
                  id="wo-assignee"
                  className={SELECT_CLASS}
                  value={form.assignee_id}
                  onChange={(e) => set('assignee_id')(e.target.value)}
                >
                  <option value="">{t('wo.unassigned')}</option>
                  {(assignees.data ?? []).map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                  {/* The current assignee, even if no longer assignable. */}
                  {workOrder?.assignee_id &&
                    !(assignees.data ?? []).some((a) => a.id === workOrder.assignee_id) && (
                      <option value={workOrder.assignee_id}>{assigneeName ?? '—'}</option>
                    )}
                </select>
              </div>
              <div className="grid gap-2">
                <Label htmlFor="wo-planned">{t('wo.field.planned')}</Label>
                <Input
                  id="wo-planned"
                  type="date"
                  value={form.planned_start_on}
                  onChange={(e) => set('planned_start_on')(e.target.value)}
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="wo-due">{t('wo.field.due')}</Label>
                <Input
                  id="wo-due"
                  type="date"
                  value={form.due_on}
                  onChange={(e) => set('due_on')(e.target.value)}
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="wo-estimate">{t('wo.field.estimate')}</Label>
                <Input
                  id="wo-estimate"
                  inputMode="numeric"
                  value={form.estimated_minutes}
                  onChange={(e) => set('estimated_minutes')(e.target.value)}
                />
              </div>
            </fieldset>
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
            <Button type="submit" disabled={!ready}>
              {save.isPending ? t('common.saving') : t('common.save')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
