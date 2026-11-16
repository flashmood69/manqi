// Pieces shared by the PM screens: the query key and recurrence text.

import { type MessageKey, t } from '../../../shared/i18n/index.ts';
import type { PmIntervalUnit, PmRecurrence, PmSchedule } from '../../../shared/schemas/pm.ts';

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

/** "Every 3 months · fixed dates". */
export function recurrenceText(
  s: Pick<PmSchedule, 'interval_count' | 'interval_unit' | 'recurrence'>,
): string {
  return `${t(EVERY[s.interval_unit], { count: s.interval_count })} · ${t(RECURRENCE_LABEL[s.recurrence])}`;
}
