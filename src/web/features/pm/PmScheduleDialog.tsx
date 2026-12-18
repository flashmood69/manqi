// Create or edit a PM schedule (DECISIONS B-55, B-57, B-59, B-99). A new schedule picks a site
// and an asset (or gets the asset of the asset page), then a calendar or meter trigger; asset,
// trigger and meter are fixed afterwards. Edits send only the changed fields. The server keeps
// a calendar schedule's next due date; a meter schedule's due reading is the manager's to set.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { can } from '../../../shared/domain/permissions.ts';
import { maxLeadDays } from '../../../shared/domain/pm.ts';
import { type MessageKey, t } from '../../../shared/i18n/index.ts';
import { newId } from '../../../shared/ids.ts';
import type { ListResponse } from '../../../shared/schemas/common.ts';
import {
  PM_INTERVAL_UNITS,
  PM_RECURRENCES,
  PM_TRIGGER_TYPES,
  type PmIntervalUnit,
  type PmRecurrence,
  type PmSchedule,
  type PmTemplate,
  type PmTriggerType,
} from '../../../shared/schemas/pm.ts';
import type { Sensor } from '../../../shared/schemas/telemetry.ts';
import { WO_PRIORITIES, type WoPriority } from '../../../shared/schemas/work-orders.ts';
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
import { PRIORITY_LABEL } from '../requests/common.tsx';
import { useAssignees } from '../workorders/common.tsx';
import { meterText, PM_KEY, RECURRENCE_LABEL } from './common.tsx';

export type PmAssetChoice = { id: string; site_id: string; code: string; name: string };

const UNIT_LABEL: Record<PmIntervalUnit, MessageKey> = {
  days: 'pm.unit.days',
  weeks: 'pm.unit.weeks',
  months: 'pm.unit.months',
};

const RECURRENCE_HINT: Record<PmTriggerType, Record<PmRecurrence, MessageKey>> = {
  calendar: { fixed: 'pm.recurrence.fixed_hint', floating: 'pm.recurrence.floating_hint' },
  meter: { fixed: 'pm.recurrence.fixed_meter_hint', floating: 'pm.recurrence.floating_meter_hint' },
};

const METER_RECURRENCE_LABEL: Record<PmRecurrence, MessageKey> = {
  fixed: 'pm.recurrence.fixed_meter',
  floating: 'pm.recurrence.floating',
};

const TRIGGER_LABEL: Record<PmTriggerType, MessageKey> = {
  calendar: 'pm.trigger.calendar',
  meter: 'pm.trigger.meter',
};

const TRIGGER_HINT: Record<PmTriggerType, MessageKey> = {
  calendar: 'pm.trigger.calendar_hint',
  meter: 'pm.trigger.meter_hint',
};

/** A decimal typed by the user, or NaN when empty or not a number. */
function decimal(text: string): number {
  return text.trim() === '' ? Number.NaN : Number(text);
}

function saveError(err: unknown): string {
  if (err instanceof ApiError && err.code === 'VALIDATION_FAILED') {
    const issues = (err.details.issues as { path: string }[] | undefined) ?? [];
    if (issues.some((i) => i.path === 'lead_days')) return t('pm.lead_days_too_long');
  }
  return saveErrorMessage(err, t('common.error.generic'));
}

/** The asset of a new schedule: a search of the chosen site's active assets. */
function AssetSearch({
  siteId,
  onPick,
}: {
  siteId: string;
  onPick: (asset: PmAssetChoice) => void;
}) {
  const [search, setSearch] = useState('');
  const found = useQuery({
    queryKey: ['assets', 'pm-search', siteId, search],
    queryFn: () =>
      api<ListResponse<PmAssetChoice>>(
        `/assets?site_id=${siteId}&q=${encodeURIComponent(search)}&limit=10`,
      ),
    enabled: siteId !== '' && search.trim().length >= 2,
  });
  return (
    <div className="grid gap-2">
      <Label htmlFor="pm-asset-search">{t('pm.asset')}</Label>
      <Input
        id="pm-asset-search"
        type="search"
        value={search}
        disabled={siteId === ''}
        onChange={(e) => setSearch(e.target.value)}
        aria-describedby="pm-asset-hint"
      />
      <p id="pm-asset-hint" className="text-sm text-muted-foreground">
        {t('pm.asset_hint')}
      </p>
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
                  onClick={() => onPick(a)}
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

/**
 * `schedule` null: a new schedule, for `asset` when given (the asset page). Otherwise the edit
 * form of that schedule.
 */
export function PmScheduleDialog({
  schedule,
  asset,
  onClose,
}: {
  schedule: PmSchedule | null;
  asset: PmAssetChoice | null;
  onClose: () => void;
}) {
  const { user } = useSession();
  const queryClient = useQueryClient();
  const [opId] = useState(newId);
  const sites = useSites();
  const managed = (sites.data?.items ?? []).filter(
    (s) => s.archived_at === null && can(user, 'pm.manage', { site_id: s.id }),
  );
  const [siteId, setSiteId] = useState(schedule?.site_id ?? asset?.site_id ?? '');
  const [picked, setPicked] = useState<PmAssetChoice | null>(
    schedule
      ? {
          id: schedule.asset_id,
          site_id: schedule.site_id,
          code: schedule.asset_code,
          name: schedule.asset_name,
        }
      : asset,
  );
  const effectiveSite = siteId || (managed.length === 1 ? (managed[0]?.id ?? '') : '');
  const [form, setForm] = useState({
    trigger_type: schedule?.trigger_type ?? ('calendar' as PmTriggerType),
    sensor_id: schedule?.meter?.sensor_id ?? '',
    meter_interval: schedule?.meter ? String(schedule.meter.interval) : '',
    next_due_value: schedule?.meter ? String(schedule.meter.next_due_value) : '',
    template_id: schedule?.template_id ?? '',
    recurrence: schedule?.recurrence ?? ('fixed' as PmRecurrence),
    interval_count: String(schedule?.interval_count ?? 1),
    interval_unit: schedule?.interval_unit ?? ('months' as PmIntervalUnit),
    anchor_on: schedule?.anchor_on ?? '',
    lead_days: String(schedule?.lead_days ?? 0),
    priority: schedule?.priority ?? ('medium' as WoPriority),
    assignee_id: schedule?.assignee_id ?? '',
  });
  const [error, setError] = useState<string | null>(null);

  const templates = useQuery({
    queryKey: ['pm-templates', { showArchived: false }],
    queryFn: () => api<ListResponse<PmTemplate>>('/pm-templates?limit=1000'),
  });
  const templateChoices = templates.data?.items ?? [];
  const assignees = useAssignees(picked?.site_id ?? null, true);
  const meter = form.trigger_type === 'meter';
  // A new meter schedule picks one of the asset's active counters (B-99).
  const sensors = useQuery({
    queryKey: ['sensors', 'asset', picked?.id ?? '', false],
    queryFn: () => api<ListResponse<Sensor>>(`/assets/${picked?.id}/sensors`),
    enabled: meter && !schedule && picked !== null,
  });
  const counters = (sensors.data?.items ?? []).filter(
    (sensor) => sensor.kind === 'counter' && sensor.archived_at === null,
  );
  const counter = counters.find((c) => c.id === form.sensor_id) ?? null;
  const meterUnit = schedule?.meter?.unit ?? counter?.unit ?? '';
  const meterValue = schedule?.meter ? schedule.meter.value : (counter?.last_value ?? null);
  const interval = decimal(form.meter_interval);
  const dueValue = decimal(form.next_due_value);
  const meterReady =
    form.sensor_id !== '' && interval > 0 && Number.isFinite(dueValue) && dueValue >= 0;

  const count = Number(form.interval_count);
  const lead = Number(form.lead_days);
  const maxLead = Number.isInteger(count) && count > 0 ? maxLeadDays(count, form.interval_unit) : 0;
  const leadTooLong = Number.isInteger(lead) && lead > maxLead;

  const save = useMutation({
    mutationFn: () => {
      const common = {
        template_id: form.template_id,
        recurrence: form.recurrence,
        priority: form.priority,
        assignee_id: form.assignee_id || null,
      };
      const fields: Record<string, unknown> = meter
        ? { ...common, meter_interval: interval, next_due_value: dueValue }
        : {
            ...common,
            interval_count: count,
            interval_unit: form.interval_unit,
            anchor_on: form.anchor_on,
            lead_days: lead,
          };
      if (!schedule) {
        return api<PmSchedule>('/pm-schedules', {
          method: 'POST',
          body: {
            op_id: opId,
            trigger_type: form.trigger_type,
            asset_id: picked?.id,
            ...(meter ? { sensor_id: form.sensor_id } : {}),
            ...fields,
          },
        });
      }
      const current: Record<string, unknown> = {
        ...schedule,
        meter_interval: schedule.meter?.interval,
        next_due_value: schedule.meter?.next_due_value,
      };
      const changed = Object.fromEntries(
        Object.entries(fields).filter(([key, value]) => value !== current[key]),
      );
      return api<PmSchedule>(`/pm-schedules/${schedule.id}`, {
        method: 'PATCH',
        body: { version: schedule.version, ...changed },
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: PM_KEY });
      onClose();
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === 'VERSION_CONFLICT') {
        void queryClient.invalidateQueries({ queryKey: PM_KEY });
      }
      setError(saveError(err));
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    save.mutate();
  }

  const set = (key: keyof typeof form) => (value: string) => setForm({ ...form, [key]: value });

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogTitle>{schedule ? t('pm.edit_title') : t('pm.new_title')}</DialogTitle>
        <DialogDescription className="sr-only">{t('pm.dialog_body')}</DialogDescription>
        <form className="grid gap-4" onSubmit={submit} noValidate>
          {picked ? (
            <div className="grid gap-2">
              <p className="text-sm font-medium">{t('pm.asset')}</p>
              <div className="flex flex-wrap items-center gap-3">
                <span>
                  <span className="font-medium">{picked.code}</span> · {picked.name}
                </span>
                {!schedule && !asset && (
                  <Button type="button" variant="outline" size="sm" onClick={() => setPicked(null)}>
                    {t('wo.asset_clear')}
                  </Button>
                )}
              </div>
              {schedule && <p className="text-sm text-muted-foreground">{t('pm.asset_fixed')}</p>}
            </div>
          ) : (
            <>
              {managed.length > 1 && (
                <div className="grid gap-2">
                  <Label htmlFor="pm-site">{t('wo.field.site')}</Label>
                  <select
                    id="pm-site"
                    className={SELECT_CLASS}
                    value={siteId}
                    onChange={(e) => setSiteId(e.target.value)}
                  >
                    <option value="">{t('pm.choose')}</option>
                    {managed.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.code} · {s.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <AssetSearch siteId={effectiveSite} onPick={setPicked} />
            </>
          )}
          <div className="grid gap-2">
            <Label htmlFor="pm-template">{t('pm.template')}</Label>
            <select
              id="pm-template"
              className={SELECT_CLASS}
              value={form.template_id}
              onChange={(e) => set('template_id')(e.target.value)}
            >
              <option value="">{t('pm.choose')}</option>
              {schedule && !templateChoices.some((p) => p.id === schedule.template_id) && (
                <option value={schedule.template_id}>{schedule.template_name}</option>
              )}
              {templateChoices.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          {schedule ? (
            <p className="text-sm text-muted-foreground">
              {t(TRIGGER_LABEL[schedule.trigger_type])}
              {schedule.meter && ` · ${schedule.meter.sensor_key}`} · {t('pm.trigger_fixed')}
            </p>
          ) : (
            <fieldset className="grid gap-2">
              <legend className="text-sm font-medium">{t('pm.trigger')}</legend>
              {PM_TRIGGER_TYPES.map((type) => (
                <label key={type} className="flex min-h-11 items-start gap-2 text-sm">
                  <input
                    type="radio"
                    name="pm-trigger"
                    value={type}
                    checked={form.trigger_type === type}
                    onChange={() => set('trigger_type')(type)}
                    className="mt-1 size-4"
                  />
                  <span>
                    <span className="font-medium">{t(TRIGGER_LABEL[type])}</span>
                    <span className="block text-muted-foreground">{t(TRIGGER_HINT[type])}</span>
                  </span>
                </label>
              ))}
            </fieldset>
          )}
          {meter && !schedule && picked && (
            <div className="grid gap-2">
              <Label htmlFor="pm-meter-sensor">{t('pm.meter_sensor')}</Label>
              <select
                id="pm-meter-sensor"
                className={SELECT_CLASS}
                value={form.sensor_id}
                onChange={(e) => set('sensor_id')(e.target.value)}
              >
                <option value="">{t('pm.choose')}</option>
                {counters.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.sensor_key} ({c.unit})
                  </option>
                ))}
              </select>
              {sensors.isSuccess && counters.length === 0 && (
                <p className="text-sm text-muted-foreground">{t('pm.meter_sensor_none')}</p>
              )}
            </div>
          )}
          <fieldset className="grid gap-2">
            <legend className="text-sm font-medium">{t('pm.recurrence')}</legend>
            {PM_RECURRENCES.map((r) => (
              <label key={r} className="flex min-h-11 items-start gap-2 text-sm">
                <input
                  type="radio"
                  name="pm-recurrence"
                  value={r}
                  checked={form.recurrence === r}
                  onChange={() => set('recurrence')(r)}
                  className="mt-1 size-4"
                />
                <span>
                  <span className="font-medium">
                    {t(meter ? METER_RECURRENCE_LABEL[r] : RECURRENCE_LABEL[r])}
                  </span>
                  <span className="block text-muted-foreground">
                    {t(RECURRENCE_HINT[form.trigger_type][r])}
                  </span>
                </span>
              </label>
            ))}
          </fieldset>
          {meter && (
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="grid gap-2">
                <Label htmlFor="pm-meter-interval">
                  {meterUnit ? t('pm.meter_interval', { unit: meterUnit }) : t('pm.every')}
                </Label>
                <Input
                  id="pm-meter-interval"
                  type="number"
                  inputMode="decimal"
                  min={0}
                  step="any"
                  value={form.meter_interval}
                  onChange={(e) => set('meter_interval')(e.target.value)}
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="pm-meter-due">
                  {meterUnit
                    ? t(schedule ? 'pm.meter_next_due' : 'pm.meter_first_due', { unit: meterUnit })
                    : t('pm.meter_first_due_plain')}
                </Label>
                <Input
                  id="pm-meter-due"
                  type="number"
                  inputMode="decimal"
                  min={0}
                  step="any"
                  value={form.next_due_value}
                  onChange={(e) => set('next_due_value')(e.target.value)}
                  aria-describedby="pm-meter-due-hint"
                />
                <p id="pm-meter-due-hint" className="text-sm text-muted-foreground">
                  {meterValue === null
                    ? t('pm.meter_now_none')
                    : t('pm.meter_now', { value: meterText(meterValue, meterUnit) })}{' '}
                  {t('pm.meter_next_due_hint')}
                </p>
              </div>
            </div>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            {!meter && (
              <>
                <div className="grid gap-2">
                  <Label htmlFor="pm-interval-count">{t('pm.every')}</Label>
                  <Input
                    id="pm-interval-count"
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={999}
                    value={form.interval_count}
                    onChange={(e) => set('interval_count')(e.target.value)}
                  />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="pm-interval-unit">{t('pm.unit')}</Label>
                  <select
                    id="pm-interval-unit"
                    className={SELECT_CLASS}
                    value={form.interval_unit}
                    onChange={(e) => set('interval_unit')(e.target.value)}
                  >
                    {PM_INTERVAL_UNITS.map((u) => (
                      <option key={u} value={u}>
                        {t(UNIT_LABEL[u])}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="pm-anchor">{t('pm.anchor_on')}</Label>
                  <Input
                    id="pm-anchor"
                    type="date"
                    value={form.anchor_on}
                    onChange={(e) => set('anchor_on')(e.target.value)}
                    aria-describedby="pm-anchor-hint"
                  />
                  <p id="pm-anchor-hint" className="text-sm text-muted-foreground">
                    {t('pm.anchor_hint')}
                  </p>
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="pm-lead">{t('pm.lead_days')}</Label>
                  <Input
                    id="pm-lead"
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={maxLead}
                    value={form.lead_days}
                    onChange={(e) => set('lead_days')(e.target.value)}
                    aria-describedby="pm-lead-hint"
                    aria-invalid={leadTooLong}
                  />
                  <p
                    id="pm-lead-hint"
                    className={
                      leadTooLong ? 'text-sm text-destructive' : 'text-sm text-muted-foreground'
                    }
                  >
                    {t('pm.lead_days_hint', { max: maxLead })}
                  </p>
                </div>
              </>
            )}
            <div className="grid gap-2">
              <Label htmlFor="pm-priority">{t('pm.priority')}</Label>
              <select
                id="pm-priority"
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
              <Label htmlFor="pm-assignee">{t('pm.assignee')}</Label>
              <select
                id="pm-assignee"
                className={SELECT_CLASS}
                value={form.assignee_id}
                disabled={!picked}
                onChange={(e) => set('assignee_id')(e.target.value)}
              >
                <option value="">{t('pm.unassigned')}</option>
                {schedule?.assignee_id &&
                  !(assignees.data ?? []).some((a) => a.id === schedule.assignee_id) && (
                    <option value={schedule.assignee_id}>{schedule.assignee_name}</option>
                  )}
                {(assignees.data ?? []).map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </div>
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
            <Button
              type="submit"
              disabled={
                save.isPending ||
                !picked ||
                form.template_id === '' ||
                (meter ? !meterReady : form.anchor_on === '' || leadTooLong)
              }
            >
              {save.isPending ? t('common.saving') : t('common.save')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
