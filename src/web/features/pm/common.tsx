// Pieces shared by the PM screens: the query key, recurrence and next-due text.

import { type MessageKey, t } from '../../../shared/i18n/index.ts';
import type { PmIntervalUnit, PmRecurrence, PmSchedule } from '../../../shared/schemas/pm.ts';
import { formatDay, formatNumber } from '../../lib/format.ts';

/** Every schedule and forecast query starts with this key; one invalidation refreshes them. */
export const PM_KEY = ['pm'] as const;

const EVERY: Record<PmIntervalUnit, MessageKey> = {
  days: 'pm.every.days',
  weeks: 'pm.every.weeks',
  months: 'pm.every.months',
};

export const RECURRENCE_LABEL: Record<PmRecurrence, MessageKey> = {
  fixed: 'pm.recurrence.fixed',
  floating: 'pm.recurrence.floating',
};

const METER_RECURRENCE_LABEL: Record<PmRecurrence, MessageKey> = {
  fixed: 'pm.recurrence.fixed_meter',
  floating: 'pm.recurrence.floating',
};

/** "1,500 h": a meter value in its unit. */
export function meterText(value: number, unit: string): string {
  return `${formatNumber(value)} ${unit}`;
}

/** "Every 3 months · fixed dates", or for meter PM "Every 500 h · fixed readings" (B-99). */
export function recurrenceText(
  s: Pick<PmSchedule, 'interval_count' | 'interval_unit' | 'recurrence' | 'meter'>,
): string {
  if (s.meter) {
    return `${t('pm.every_meter', { value: meterText(s.meter.interval, s.meter.unit) })} · ${t(METER_RECURRENCE_LABEL[s.recurrence])}`;
  }
  const unit = s.interval_unit ?? 'months';
  return `${t(EVERY[unit], { count: s.interval_count ?? 1 })} · ${t(RECURRENCE_LABEL[s.recurrence])}`;
}

/**
 * When a schedule is next due: its date, or for meter PM "at 1,500 h (now 1,320 h)" (B-99). A
 * floating meter schedule with work done counts from the meter at the close: the job keeps the
 * reading up to date within a minute.
 */
export function nextDueText(s: Pick<PmSchedule, 'next_due_on' | 'meter'>): string {
  if (s.meter) {
    const due = meterText(s.meter.next_due_value, s.meter.unit);
    return s.meter.value === null
      ? t('pm.due_at_reading_none', { due })
      : t('pm.due_at_reading', { due, now: meterText(s.meter.value, s.meter.unit) });
  }
  return s.next_due_on ? formatDay(s.next_due_on) : '—';
}
