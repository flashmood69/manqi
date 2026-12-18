// The rules of one sensor on the asset page's Sensors panel (PRD IOT-04; DECISIONS B-94, B-97):
// each rule's condition, action and state; Admins and Managers of the site add, edit, activate
// or deactivate, archive and restore rules. Technicians read them.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { type MessageKey, t } from '../../../shared/i18n/index.ts';
import { newId } from '../../../shared/ids.ts';
import type { ListResponse } from '../../../shared/schemas/common.ts';
import type { PmTemplate } from '../../../shared/schemas/pm.ts';
import {
  RULE_OPERATORS,
  type Rule,
  type RuleAction,
  type RuleOperator,
  type RuleState,
} from '../../../shared/schemas/rules.ts';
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
import { formatNumber } from '../../lib/format.ts';
import { SELECT_CLASS } from '../assets/common.tsx';
import { PRIORITY_LABEL } from '../requests/common.tsx';

/** Every rule query starts with this key; live `rule.changed` and `sensor.changed` refresh it. */
export const RULES_KEY = ['rules'] as const;

const OPERATOR_LABEL: Record<RuleOperator, MessageKey> = {
  '>': 'rules.operator.gt',
  '>=': 'rules.operator.gte',
  '<': 'rules.operator.lt',
  '<=': 'rules.operator.lte',
};

/** How a condition shows an operator; also used by the alert log. */
export const OPERATOR_SIGN: Record<RuleOperator, string> = {
  '>': '>',
  '>=': '≥',
  '<': '<',
  '<=': '≤',
};

const STATE_LABEL: Record<RuleState, MessageKey> = {
  normal: 'rules.state.normal',
  pending: 'rules.state.pending',
  firing: 'rules.state.firing',
};

const STATE_CLASS: Record<RuleState, string> = {
  normal: 'border-border text-muted-foreground',
  pending: 'border-amber-600 text-amber-800 dark:text-amber-300',
  firing: 'border-destructive text-destructive',
};

function ruleError(err: unknown): string {
  if (err instanceof ApiError && err.code === 'SENSOR_ARCHIVED') return t('rules.sensor_archived');
  if (err instanceof ApiError && err.code === 'ASSET_ARCHIVED') return t('sensors.asset_archived');
  return saveErrorMessage(err, t('common.error.generic'));
}

/** "> 8.5 mm/s for 300 s" */
export function conditionText(rule: Rule): string {
  const params = {
    operator: OPERATOR_SIGN[rule.operator],
    threshold: formatNumber(rule.threshold),
    unit: rule.unit,
    seconds: rule.duration_s,
  };
  return rule.duration_s > 0 ? t('rules.condition_for', params) : t('rules.condition', params);
}

function actionText(rule: Rule): string {
  if (rule.action === 'alert' || rule.wo_priority === null) return t('rules.then_alert');
  const priority = t(PRIORITY_LABEL[rule.wo_priority]);
  return rule.pm_template_name
    ? t('rules.then_pm', { priority, template: rule.pm_template_name })
    : t('rules.then_wo', { priority });
}

type Form = {
  name: string;
  operator: RuleOperator;
  threshold: string;
  duration_s: string;
  hysteresis: string;
  action: RuleAction;
  wo_priority: WoPriority;
  pm_template_id: string;
  is_active: boolean;
};

function RuleFormDialog({
  sensor,
  rule,
  onClose,
}: {
  sensor: Sensor;
  rule: Rule | null;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [opId] = useState(newId);
  const [form, setForm] = useState<Form>({
    name: rule?.name ?? '',
    operator: rule?.operator ?? '>',
    threshold: rule ? String(rule.threshold) : '',
    duration_s: String(rule?.duration_s ?? 0),
    hysteresis: String(rule?.hysteresis ?? 0),
    action: rule?.action ?? 'alert',
    wo_priority: rule?.wo_priority ?? 'medium',
    pm_template_id: rule?.pm_template_id ?? '',
    is_active: rule?.is_active ?? true,
  });
  const [error, setError] = useState<string | null>(null);
  const templates = useQuery({
    queryKey: ['pm-templates', { showArchived: false }],
    queryFn: () => api<ListResponse<PmTemplate>>('/pm-templates?limit=1000'),
    enabled: form.action === 'alert_wo',
  });

  const save = useMutation({
    mutationFn: (fields: Record<string, unknown>) => {
      if (rule) {
        const body: Record<string, unknown> = { version: rule.version };
        for (const [key, value] of Object.entries(fields)) {
          if (value !== rule[key as keyof Rule]) body[key] = value;
        }
        return api<Rule>(`/rules/${rule.id}`, { method: 'PATCH', body });
      }
      return api<Rule>(`/sensors/${sensor.id}/rules`, {
        method: 'POST',
        body: { op_id: opId, ...fields },
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: RULES_KEY });
      onClose();
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === 'VERSION_CONFLICT') {
        void queryClient.invalidateQueries({ queryKey: RULES_KEY });
      }
      setError(ruleError(err));
    },
  });

  function set<K extends keyof Form>(key: K) {
    return (value: Form[K]) => setForm((f) => ({ ...f, [key]: value }));
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    const numbers = [form.threshold, form.duration_s, form.hysteresis].map((v) =>
      v.trim() === '' ? Number.NaN : Number(v),
    );
    if (numbers.some((n) => !Number.isFinite(n))) {
      setError(t('common.error.invalid'));
      return;
    }
    const [threshold, duration, hysteresis] = numbers as [number, number, number];
    const workOrder = form.action === 'alert_wo';
    const fields = {
      name: form.name.trim(),
      operator: form.operator,
      threshold,
      duration_s: duration,
      hysteresis,
      action: form.action,
      wo_priority: workOrder ? form.wo_priority : null,
      pm_template_id: workOrder && form.pm_template_id !== '' ? form.pm_template_id : null,
      is_active: form.is_active,
    };
    if (rule && Object.entries(fields).every(([k, v]) => v === rule[k as keyof Rule])) {
      onClose();
      return;
    }
    save.mutate(fields);
  }

  const unit = sensor.unit;
  // A template the rule keeps although it was archived since is still offered.
  const templateChoices = templates.data?.items ?? [];
  const keptTemplate =
    rule?.pm_template_id && !templateChoices.some((tpl) => tpl.id === rule.pm_template_id)
      ? { id: rule.pm_template_id, name: rule.pm_template_name ?? '' }
      : null;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogTitle>
          {rule
            ? t('rules.edit_title', { name: rule.name })
            : t('rules.new_title', { key: sensor.sensor_key })}
        </DialogTitle>
        <DialogDescription>{t('rules.body', { key: sensor.sensor_key, unit })}</DialogDescription>
        <form className="grid gap-4" onSubmit={submit} noValidate>
          <div className="grid gap-2">
            <Label htmlFor="rule-name">{t('rules.name')}</Label>
            <Input
              id="rule-name"
              value={form.name}
              onChange={(e) => set('name')(e.target.value)}
              maxLength={200}
              required
            />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-2">
              <Label htmlFor="rule-operator">{t('rules.operator')}</Label>
              <select
                id="rule-operator"
                className={SELECT_CLASS}
                value={form.operator}
                onChange={(e) => set('operator')(e.target.value as RuleOperator)}
              >
                {RULE_OPERATORS.map((op) => (
                  <option key={op} value={op}>
                    {t(OPERATOR_LABEL[op])}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid gap-2">
              <Label htmlFor="rule-threshold">{t('rules.threshold', { unit })}</Label>
              <Input
                id="rule-threshold"
                type="number"
                inputMode="decimal"
                step="any"
                value={form.threshold}
                onChange={(e) => set('threshold')(e.target.value)}
                required
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="rule-duration">{t('rules.duration')}</Label>
              <Input
                id="rule-duration"
                type="number"
                inputMode="numeric"
                min={0}
                max={604_800}
                step={1}
                value={form.duration_s}
                onChange={(e) => set('duration_s')(e.target.value)}
                aria-describedby="rule-duration-hint"
              />
              <p id="rule-duration-hint" className="text-sm text-muted-foreground">
                {t('rules.duration_hint')}
              </p>
            </div>
            <div className="grid gap-2">
              <Label htmlFor="rule-hysteresis">{t('rules.hysteresis', { unit })}</Label>
              <Input
                id="rule-hysteresis"
                type="number"
                inputMode="decimal"
                min={0}
                step="any"
                value={form.hysteresis}
                onChange={(e) => set('hysteresis')(e.target.value)}
                aria-describedby="rule-hysteresis-hint"
              />
              <p id="rule-hysteresis-hint" className="text-sm text-muted-foreground">
                {t('rules.hysteresis_hint')}
              </p>
            </div>
          </div>
          <div className="grid gap-2">
            <Label htmlFor="rule-action">{t('rules.action')}</Label>
            <select
              id="rule-action"
              className={SELECT_CLASS}
              value={form.action}
              onChange={(e) => set('action')(e.target.value as RuleAction)}
            >
              <option value="alert">{t('rules.action.alert')}</option>
              <option value="alert_wo">{t('rules.action.alert_wo')}</option>
            </select>
          </div>
          {form.action === 'alert_wo' && (
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="grid gap-2">
                <Label htmlFor="rule-priority">{t('rules.priority')}</Label>
                <select
                  id="rule-priority"
                  className={SELECT_CLASS}
                  value={form.wo_priority}
                  onChange={(e) => set('wo_priority')(e.target.value as WoPriority)}
                >
                  {WO_PRIORITIES.map((p) => (
                    <option key={p} value={p}>
                      {t(PRIORITY_LABEL[p])}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid gap-2">
                <Label htmlFor="rule-template">{t('rules.template')}</Label>
                <select
                  id="rule-template"
                  className={SELECT_CLASS}
                  value={form.pm_template_id}
                  onChange={(e) => set('pm_template_id')(e.target.value)}
                  aria-describedby="rule-template-hint"
                >
                  <option value="">{t('rules.template_none')}</option>
                  {keptTemplate && <option value={keptTemplate.id}>{keptTemplate.name}</option>}
                  {templateChoices.map((tpl) => (
                    <option key={tpl.id} value={tpl.id}>
                      {tpl.name}
                    </option>
                  ))}
                </select>
              </div>
              <p id="rule-template-hint" className="text-sm text-muted-foreground sm:col-span-2">
                {t('rules.template_hint')}
              </p>
            </div>
          )}
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={form.is_active}
              onChange={(e) => set('is_active')(e.target.checked)}
              className="size-4"
            />
            {t('rules.is_active')}
          </label>
          {rule && <p className="text-sm text-muted-foreground">{t('rules.reset_hint')}</p>}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending ? t('common.saving') : t('common.save')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** The rules of `sensor` (from the asset's rule list) with their controls. */
export function SensorRules({
  sensor,
  rules,
  manage,
  canAdd,
}: {
  sensor: Sensor;
  rules: Rule[];
  manage: boolean;
  /** The sensor and its asset are active. */
  canAdd: boolean;
}) {
  const queryClient = useQueryClient();
  const [dialog, setDialog] = useState<{ rule: Rule | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const change = useMutation({
    mutationFn: ({ rule, to }: { rule: Rule; to: 'archive' | 'restore' | 'on' | 'off' }) =>
      to === 'archive' || to === 'restore'
        ? api<Rule>(`/rules/${rule.id}/${to}`, { method: 'POST' })
        : api<Rule>(`/rules/${rule.id}`, {
            method: 'PATCH',
            body: { version: rule.version, is_active: to === 'on' },
          }),
    onSuccess: () => {
      setError(null);
      void queryClient.invalidateQueries({ queryKey: RULES_KEY });
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === 'VERSION_CONFLICT') {
        void queryClient.invalidateQueries({ queryKey: RULES_KEY });
      }
      setError(ruleError(err));
    },
  });

  if (rules.length === 0 && !(manage && canAdd)) return null;
  const titleId = `rules-${sensor.id}`;
  return (
    <section className="grid gap-2 rounded-md border p-3" aria-labelledby={titleId}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={titleId} className="text-sm font-semibold">
          {t('rules.title', { key: sensor.sensor_key })}
        </h3>
        {manage && canAdd && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => setDialog({ rule: null })}
            aria-label={t('rules.add_to', { key: sensor.sensor_key })}
          >
            {t('rules.add')}
          </Button>
        )}
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {rules.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('rules.empty')}</p>
      ) : (
        <ul className="grid gap-2">
          {rules.map((rule) => (
            <li key={rule.id} className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                <span className="font-medium">{rule.name}</span>
                <span>{conditionText(rule)}</span>
                <span className="text-muted-foreground">{actionText(rule)}</span>
                {rule.archived_at ? (
                  <span className="text-muted-foreground">{t('common.archived')}</span>
                ) : rule.is_active ? (
                  <span className={`rounded border px-1.5 text-xs ${STATE_CLASS[rule.state]}`}>
                    {t(STATE_LABEL[rule.state])}
                  </span>
                ) : (
                  <span className="text-muted-foreground">{t('rules.inactive')}</span>
                )}
              </span>
              {manage && (
                <span className="flex flex-wrap gap-2">
                  {!rule.archived_at && (
                    <>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setDialog({ rule })}
                        aria-label={`${t('common.edit')} ${rule.name}`}
                      >
                        {t('common.edit')}
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={change.isPending}
                        onClick={() => change.mutate({ rule, to: rule.is_active ? 'off' : 'on' })}
                        aria-label={`${rule.is_active ? t('rules.deactivate') : t('rules.activate')} ${rule.name}`}
                      >
                        {rule.is_active ? t('rules.deactivate') : t('rules.activate')}
                      </Button>
                    </>
                  )}
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={change.isPending}
                    onClick={() =>
                      change.mutate({ rule, to: rule.archived_at ? 'restore' : 'archive' })
                    }
                    aria-label={`${rule.archived_at ? t('common.restore') : t('common.archive')} ${rule.name}`}
                  >
                    {rule.archived_at ? t('common.restore') : t('common.archive')}
                  </Button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {dialog && (
        <RuleFormDialog sensor={sensor} rule={dialog.rule} onClose={() => setDialog(null)} />
      )}
    </section>
  );
}
