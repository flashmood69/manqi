// Work orders (ARCHITECTURE §7, PRD WO-01–04, DECISIONS B-02, B-03, B-38): enumerations.
// API types and request schemas are added with the work-order endpoints.

/** B-02. `on_hold` is labelled "Pending parts" when the hold reason is `parts` (WO-03). */
export const WO_STATUSES = [
  'open',
  'in_progress',
  'on_hold',
  'completed',
  'verified',
  'cancelled',
] as const;
export type WoStatus = (typeof WO_STATUSES)[number];

/** B-02: a hold always has one of these reasons. */
export const WO_HOLD_REASONS = ['parts', 'access', 'other'] as const;
export type WoHoldReason = (typeof WO_HOLD_REASONS)[number];

/** WO-02, highest first. New work orders default to `medium` (B-38). */
export const WO_PRIORITIES = ['critical', 'high', 'medium', 'low'] as const;
export type WoPriority = (typeof WO_PRIORITIES)[number];

/** B-04 distinguishes corrective from PM work (B-38). */
export const WO_KINDS = ['corrective', 'preventive'] as const;
export type WoKind = (typeof WO_KINDS)[number];

/** Entries of the append-only WO timeline; later milestones add labor, photo and part events. */
export const WO_EVENT_TYPES = ['status_change', 'note'] as const;
export type WoEventType = (typeof WO_EVENT_TYPES)[number];
