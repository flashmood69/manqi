// Preventive maintenance (ARCHITECTURE §7, PRD PM-01–03, DECISIONS B-55): enumerations.

/** Release 1 calendar PM; meter triggers come with M13. */
export const PM_TRIGGER_TYPES = ['calendar'] as const;
export type PmTriggerType = (typeof PM_TRIGGER_TYPES)[number];

/** `fixed`: anchor + n × interval; `floating`: counted from the previous completion. */
export const PM_RECURRENCES = ['fixed', 'floating'] as const;
export type PmRecurrence = (typeof PM_RECURRENCES)[number];

export const PM_INTERVAL_UNITS = ['days', 'weeks', 'months'] as const;
export type PmIntervalUnit = (typeof PM_INTERVAL_UNITS)[number];
