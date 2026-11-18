import { describe, expect, test } from 'vitest';
import type { SyncOp } from '../../shared/schemas/sync.ts';
import { opSummary, rejectionReason, type SummaryNames } from './op-summary.ts';

const NAMES: SummaryNames = {
  parts: [{ id: 'p1', code: 'SEAL-20', unit_code: 'PCS' }],
  lookups: [{ id: 'mech', label: 'Mechanical' }],
  steps: [{ id: 's1', label: 'Check the seal' }],
};

function op(type: SyncOp['type'], payload: Record<string, unknown> = {}): SyncOp {
  return { op_id: 'o1', type, wo_id: 'w1', payload, created_at: '2026-11-18T08:00:00.000Z' };
}

describe('opSummary', () => {
  test('status steps, with the hold reason and the text when there are any', () => {
    expect(opSummary(op('start'), NAMES)).toBe('Status: Start');
    expect(opSummary(op('resume', { reason: '   ' }), NAMES)).toBe('Status: Resume');
    expect(opSummary(op('hold', { hold_reason: 'parts' }), NAMES)).toBe(
      'Status: Put on hold (Waiting for parts)',
    );
    expect(opSummary(op('hold', { hold_reason: 'other', reason: 'Crane' }), NAMES)).toBe(
      'Status: Put on hold (Other reason – Crane)',
    );
    expect(opSummary(op('hold', { hold_reason: 'unknown' }), NAMES)).toBe('Status: Put on hold');
    expect(opSummary(op('complete', { reason: 'All done.' }), NAMES)).toBe(
      'Status: Complete (All done.)',
    );
  });

  test('notes keep their text and lines', () => {
    expect(opSummary(op('add_note', { body: 'Seal worn.\nReplaced.' }), NAMES)).toBe(
      'Note: Seal worn.\nReplaced.',
    );
    expect(opSummary(op('add_note', {}), NAMES)).toBe('Note: ');
  });

  test('labor with its category when known', () => {
    expect(opSummary(op('log_labor', { minutes: 45, labor_category_id: 'mech' }), NAMES)).toBe(
      'Labor: 45 min · Mechanical',
    );
    expect(opSummary(op('log_labor', { minutes: 1440, labor_category_id: 'gone' }), NAMES)).toBe(
      'Labor: 1,440 min',
    );
  });

  test('checklist results by step name, values as numbers', () => {
    expect(opSummary(op('set_checklist_result', { item_id: 's1', result: 'not_ok' }), NAMES)).toBe(
      'Check the seal: Not OK',
    );
    expect(
      opSummary(op('set_checklist_result', { item_id: 'x', result: 'value', value: 4.5 }), NAMES),
    ).toBe('Checklist step: 4.5');
    expect(opSummary(op('set_checklist_result', { item_id: 's1', result: 'odd' }), NAMES)).toBe(
      'Check the seal: OK',
    );
  });

  test('parts, photos and requests', () => {
    expect(opSummary(op('consume_part', { part_id: 'p1', quantity: 2.5 }), NAMES)).toBe(
      'Part used: 2.5 PCS SEAL-20',
    );
    expect(opSummary(op('consume_part', { part_id: 'p9', quantity: 1 }), NAMES)).toBe(
      'Part used: 1 a part',
    );
    expect(opSummary(op('attach_photo', { file_id: 'f1' }), NAMES)).toBe('Photo');
    expect(opSummary(op('create_request', { description: ' Leak ' }), NAMES)).toBe(
      'Work request: Leak',
    );
    expect(opSummary(op('create_request', {}), NAMES)).toBe('Work request: ');
  });
});

describe('rejectionReason', () => {
  test('known codes in words; others use the server’s message', () => {
    expect(rejectionReason('WO_CLOSED')).toBe('The work order was closed or cancelled.');
    expect(rejectionReason('PAYLOAD_TOO_LARGE')).toBe('The photo is too large.');
    expect(rejectionReason('RATE_LIMITED')).toBeNull();
  });
});
