import { describe, expect, test } from 'vitest';
import {
  COMPLETION_MISSING,
  type CompletionInput,
  type CompletionSettings,
  checkCompletion,
  DEFAULT_COMPLETION_SETTINGS,
} from './completion.ts';

const CODES = { problem: 'p', cause: 'c', remedy: 'r' };
const NO_CODES = { problem: null, cause: null, remedy: null };

/** A corrective WO that meets every rule of B-04 with all settings on. */
function ready(overrides: Partial<CompletionInput> = {}): CompletionInput {
  return {
    kind: 'corrective',
    required_steps: [
      { id: 's1', has_result: true },
      { id: 's2', has_result: true },
    ],
    labor_count: 1,
    photo_count: 1,
    failure: CODES,
    ...overrides,
  };
}

const ALL_ON: CompletionSettings = {
  require_failure_codes: true,
  require_labor: true,
  require_photo: true,
};
const ALL_OFF: CompletionSettings = {
  require_failure_codes: false,
  require_labor: false,
  require_photo: false,
};

test('the B-04 defaults: codes and labor required, photo not', () => {
  expect(DEFAULT_COMPLETION_SETTINGS).toEqual({
    require_failure_codes: true,
    require_labor: true,
    require_photo: false,
  });
  expect(checkCompletion(ready({ photo_count: 0 }))).toEqual({
    ok: true,
    missing: [],
    checklist_item_ids: [],
  });
});

describe('each rule', () => {
  test('a WO meeting every rule can be completed', () => {
    expect(checkCompletion(ready(), ALL_ON).ok).toBe(true);
  });

  test('required steps need a result; the missing ones are listed', () => {
    const check = checkCompletion(
      ready({
        required_steps: [
          { id: 's1', has_result: false },
          { id: 's2', has_result: true },
          { id: 's3', has_result: false },
        ],
      }),
      ALL_ON,
    );
    expect(check).toEqual({ ok: false, missing: ['checklist'], checklist_item_ids: ['s1', 's3'] });
    // No required steps at all is fine.
    expect(checkCompletion(ready({ required_steps: [] }), ALL_ON).ok).toBe(true);
  });

  test('labor and photo', () => {
    expect(checkCompletion(ready({ labor_count: 0 }), ALL_ON).missing).toEqual(['labor']);
    expect(checkCompletion(ready({ photo_count: 0 }), ALL_ON).missing).toEqual(['photo']);
  });

  test('corrective WOs need each failure code', () => {
    expect(checkCompletion(ready({ failure: NO_CODES }), ALL_ON).missing).toEqual([
      'failure_problem',
      'failure_cause',
      'failure_remedy',
    ]);
    expect(checkCompletion(ready({ failure: { ...CODES, cause: null } }), ALL_ON).missing).toEqual([
      'failure_cause',
    ]);
  });

  test('preventive WOs are never asked for codes (fixed code PM)', () => {
    expect(checkCompletion(ready({ kind: 'preventive', failure: NO_CODES }), ALL_ON).ok).toBe(true);
  });

  test('everything missing at once, in the fixed order', () => {
    const check = checkCompletion(
      ready({
        required_steps: [{ id: 's1', has_result: false }],
        labor_count: 0,
        photo_count: 0,
        failure: NO_CODES,
      }),
      ALL_ON,
    );
    expect(check.missing).toEqual([...COMPLETION_MISSING]);
  });
});

describe('settings', () => {
  test('switched off, labor, photo and codes are not required; the checklist always is', () => {
    const bare = ready({
      required_steps: [{ id: 's1', has_result: false }],
      labor_count: 0,
      photo_count: 0,
      failure: NO_CODES,
    });
    expect(checkCompletion(bare, ALL_OFF)).toEqual({
      ok: false,
      missing: ['checklist'],
      checklist_item_ids: ['s1'],
    });
    expect(checkCompletion({ ...bare, required_steps: [] }, ALL_OFF).ok).toBe(true);
  });
});
