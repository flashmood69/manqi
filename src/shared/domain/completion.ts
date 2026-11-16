// What a work order needs before `in_progress → completed` (DECISIONS B-04, B-52). Pure: no
// I/O, no clock. The server checks it inside the `complete` transition; the browser uses it to
// show what is still missing before the user presses Complete.

import type { WoKind } from '../schemas/work-orders.ts';

/** Admin settings of B-04; the defaults apply until an admin screen stores them. */
export type CompletionSettings = {
  /** `wo.require_failure_codes`: corrective WOs need problem, cause and remedy codes. */
  require_failure_codes: boolean;
  /** `wo.require_labor`: at least one labor entry. */
  require_labor: boolean;
  /** `wo.require_photo`: at least one photo. */
  require_photo: boolean;
};

export const DEFAULT_COMPLETION_SETTINGS: CompletionSettings = {
  require_failure_codes: true,
  require_labor: true,
  require_photo: false,
};

/** What is missing, in the order a technician would fix it. */
export const COMPLETION_MISSING = [
  'checklist',
  'labor',
  'photo',
  'failure_problem',
  'failure_cause',
  'failure_remedy',
] as const;
export type CompletionMissing = (typeof COMPLETION_MISSING)[number];

export type CompletionInput = {
  kind: WoKind;
  /** The required checklist steps and whether each has a result (any result, n/a included). */
  required_steps: readonly { id: string; has_result: boolean }[];
  labor_count: number;
  photo_count: number;
  /** The failure codes the WO will have once completed (lookup ids). */
  failure: { problem: string | null; cause: string | null; remedy: string | null };
};

export type CompletionCheck = {
  ok: boolean;
  missing: CompletionMissing[];
  /** Required steps without a result. */
  checklist_item_ids: string[];
};

export function checkCompletion(
  input: CompletionInput,
  settings: CompletionSettings = DEFAULT_COMPLETION_SETTINGS,
): CompletionCheck {
  const missing: CompletionMissing[] = [];
  const open = input.required_steps.filter((step) => !step.has_result).map((step) => step.id);
  if (open.length > 0) missing.push('checklist');
  if (settings.require_labor && input.labor_count < 1) missing.push('labor');
  if (settings.require_photo && input.photo_count < 1) missing.push('photo');
  // Preventive work uses the fixed code PM (B-04) and is never asked for codes.
  if (settings.require_failure_codes && input.kind === 'corrective') {
    if (input.failure.problem === null) missing.push('failure_problem');
    if (input.failure.cause === null) missing.push('failure_cause');
    if (input.failure.remedy === null) missing.push('failure_remedy');
  }
  return { ok: missing.length === 0, missing, checklist_item_ids: open };
}
