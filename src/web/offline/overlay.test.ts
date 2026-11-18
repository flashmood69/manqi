import { describe, expect, test } from 'vitest';
import { DEFAULT_COMPLETION_SETTINGS } from '../../shared/domain/completion.ts';
import { DEFAULT_INVENTORY_SETTINGS } from '../../shared/domain/inventory.ts';
import { DEFAULT_WORK_ORDER_SETTINGS } from '../../shared/domain/workorder.ts';
import type { SessionUser } from '../../shared/schemas/auth.ts';
import type { Part, PartStock } from '../../shared/schemas/inventory.ts';
import type { SyncOp } from '../../shared/schemas/sync.ts';
import type {
  ChecklistItem,
  WoEvent,
  WorkOrderListItem,
} from '../../shared/schemas/work-orders.ts';
import { applyOp, type LocalPackage, overlay } from './overlay.ts';

const SITE = '019a8c7e-0000-7000-8000-00000000000a';
const OTHER_SITE = '019a8c7e-0000-7000-8000-00000000000b';
const WO = '019a8c7e-0000-7000-8000-0000000000d1';
const STEP = '019a8c7e-0000-7000-8000-0000000000c1';
const PART = '019a8c7e-0000-7000-8000-0000000000f1';
const AT = '2026-11-18T08:00:00.000Z';
const CAT = '019a8c7e-0000-7000-8000-0000000000ca';

const ME: SessionUser = {
  id: '019a8c7e-0000-7000-8000-0000000000e1',
  email: 'tess@example.test',
  name: 'Tess',
  role: 'technician',
  site_ids: [SITE],
  is_password_temporary: false,
};

function wo(overrides: Partial<WorkOrderListItem> = {}): WorkOrderListItem {
  return {
    id: WO,
    number: 7,
    site_id: SITE,
    kind: 'preventive',
    status: 'in_progress',
    hold_reason: null,
    assignee_id: ME.id,
    assignee_name: 'Tess',
    failure_problem_id: null,
    failure_cause_id: null,
    failure_remedy_id: null,
    ...overrides,
  } as WorkOrderListItem;
}

function stock(siteId: string, onHand: number, reorderPoint: number | null = 2): PartStock {
  return {
    id: `s-${siteId}`,
    site_id: siteId,
    site_code: siteId === SITE ? 'ALPHA' : 'BRAVO',
    on_hand: onHand,
    reorder_point: reorderPoint,
    is_low: false,
    low_since: null,
    version: 1,
    updated_at: AT,
  };
}

function pkg(overrides: Partial<LocalPackage> = {}): LocalPackage {
  const part = {
    id: PART,
    code: 'SEAL-20',
    name: 'Seal',
    unit_code: 'PCS',
    stock: [stock(SITE, 4), stock(OTHER_SITE, 9)],
  } as Part;
  return {
    server_time: AT,
    pulled_at: AT,
    user: ME,
    sites: [],
    settings: {
      work_orders: DEFAULT_WORK_ORDER_SETTINGS,
      completion: DEFAULT_COMPLETION_SETTINGS,
      inventory: DEFAULT_INVENTORY_SETTINGS,
    },
    work_orders: [wo()],
    checklist_items: [
      { id: STEP, wo_id: WO, is_required: true, result: null, value: null } as ChecklistItem,
      { id: 'optional', wo_id: WO, is_required: false, result: null, value: null } as ChecklistItem,
    ],
    events: [],
    part_movements: [],
    assets: [],
    asset_parts: [
      { asset_id: 'a1', part_id: PART, stock: stock(SITE, 4) },
      { asset_id: 'a2', part_id: PART, stock: null },
      { asset_id: 'a3', part_id: 'other', stock: stock(SITE, 1) },
    ] as LocalPackage['asset_parts'],
    parts: [part, { id: 'other', code: 'BOLT', stock: [] } as unknown as Part],
    lookups: [],
    pending_ids: [],
    ...overrides,
  };
}

let n = 0;
function op(type: SyncOp['type'], payload: Record<string, unknown> = {}, woId: string | null = WO) {
  n += 1;
  return {
    op_id: `019a8c7e-0000-7000-8000-${String(n).padStart(12, '0')}`,
    type,
    wo_id: woId,
    payload,
    created_at: '2026-11-18T10:30:00+02:00',
  } satisfies SyncOp;
}

function applied(p: LocalPackage, o: SyncOp, user = ME): LocalPackage {
  const result = applyOp(p, o, user);
  if (!result.ok) throw new Error(`refused: ${result.code}`);
  return result.pkg;
}

function refused(p: LocalPackage, o: SyncOp, user = ME) {
  const result = applyOp(p, o, user);
  if (result.ok) throw new Error('applied');
  return result;
}

describe('timeline entries', () => {
  test('a note is an event of the user at the op’s time, pending until pushed', () => {
    const o = op('add_note', { body: 'Seal worn.' });
    const after = applied(pkg(), o);
    expect(after.events).toEqual([
      expect.objectContaining({
        id: o.op_id,
        wo_id: WO,
        user_id: ME.id,
        user_name: 'Tess',
        event_type: 'note',
        body: 'Seal worn.',
        occurred_at: '2026-11-18T08:30:00.000Z',
      }),
    ]);
    expect(after.pending_ids).toEqual([o.op_id]);
  });

  test('labor with and without a category; a photo', () => {
    let p = applied(pkg(), op('log_labor', { minutes: 30, labor_category_id: CAT }));
    p = applied(p, op('log_labor', { minutes: 15 }));
    p = applied(p, op('attach_photo', { file_id: '019a8c7e-0000-7000-8000-0000000000aa' }));
    expect(p.events.map((e) => [e.event_type, e.minutes, e.labor_category_id, e.file_id])).toEqual([
      ['labor', 30, CAT, null],
      ['labor', 15, null, null],
      ['photo', null, null, '019a8c7e-0000-7000-8000-0000000000aa'],
    ]);
  });

  test('a checklist result updates the step and adds an event', () => {
    const p = applied(
      pkg(),
      op('set_checklist_result', { item_id: STEP, result: 'value', value: 4.5 }),
    );
    expect(p.checklist_items[0]).toMatchObject({
      result: 'value',
      value: 4.5,
      result_by_name: 'Tess',
      result_at: '2026-11-18T08:30:00.000Z',
    });
    expect(p.checklist_items[1]).toEqual(pkg().checklist_items[1]);
    expect(p.events[0]).toMatchObject({ checklist_item_id: STEP, result: 'value', value: 4.5 });
    const ok = applied(pkg(), op('set_checklist_result', { item_id: STEP, result: 'ok' }));
    expect(ok.checklist_items[0]).toMatchObject({ result: 'ok', value: null });
  });

  test('a step of another work order or none is refused', () => {
    for (const payload of [{ item_id: 'nope', result: 'ok' }, { result: 'ok' }]) {
      expect(refused(pkg(), op('set_checklist_result', payload))).toMatchObject({
        code: 'VALIDATION_FAILED',
        details: { issues: [{ path: 'payload.item_id' }] },
      });
    }
  });

  test('execution needs the permission and an open work order', () => {
    const notMine = pkg({ work_orders: [wo({ assignee_id: 'someone' })] });
    expect(refused(notMine, op('add_note', { body: 'x' }))).toMatchObject({ code: 'FORBIDDEN' });
    const closed = pkg({ work_orders: [wo({ status: 'cancelled' })] });
    expect(refused(closed, op('add_note', { body: 'x' }))).toMatchObject({ code: 'WO_CLOSED' });
    expect(
      refused(closed, op('set_checklist_result', { item_id: STEP, result: 'ok' })),
    ).toMatchObject({ code: 'WO_CLOSED' });
    expect(refused(closed, op('consume_part', { part_id: PART, quantity: 1 }))).toMatchObject({
      code: 'WO_CLOSED',
    });
  });

  test('invalid payloads are refused with the online schema’s paths', () => {
    const cases: [SyncOp['type'], Record<string, unknown>, string][] = [
      ['add_note', { body: '' }, 'payload.body'],
      ['log_labor', { minutes: 0 }, 'payload.minutes'],
      ['set_checklist_result', { item_id: STEP, result: 'value' }, 'payload.value'],
      ['consume_part', { part_id: PART, quantity: -1 }, 'payload.quantity'],
      ['attach_photo', { file_id: 'x' }, 'payload.file_id'],
      ['hold', {}, 'payload.hold_reason'],
      ['start', { failure_cause_id: 'x' }, 'payload.failure_cause_id'],
    ];
    for (const [type, payload, path] of cases) {
      const result = refused(pkg(), op(type, payload));
      expect(result.code, type).toBe('VALIDATION_FAILED');
      expect(result.details.issues, type).toContainEqual(expect.objectContaining({ path }));
    }
  });

  test('unknown work orders and requests are refused', () => {
    expect(refused(pkg(), op('add_note', { body: 'x' }, 'missing'))).toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(refused(pkg(), op('create_request', {}, null))).toMatchObject({ code: 'BAD_REQUEST' });
    expect(refused(pkg(), op('create_request', {}))).toMatchObject({ code: 'BAD_REQUEST' });
  });
});

describe('transitions', () => {
  test('start self-assigns an unassigned work order; hold and resume follow', () => {
    let p = pkg({ work_orders: [wo({ status: 'open', assignee_id: null, assignee_name: null })] });
    p = applied(p, op('start'));
    expect(p.work_orders[0]).toMatchObject({
      status: 'in_progress',
      assignee_id: ME.id,
      assignee_name: 'Tess',
    });
    p = applied(p, op('hold', { hold_reason: 'parts', reason: '  Waiting. ' }));
    expect(p.work_orders[0]).toMatchObject({ status: 'on_hold', hold_reason: 'parts' });
    expect(p.events.at(-1)).toMatchObject({
      event_type: 'status_change',
      from_status: 'in_progress',
      to_status: 'on_hold',
      hold_reason: 'parts',
      body: 'Waiting.',
    });
    p = applied(p, op('resume'));
    expect(p.work_orders[0]).toMatchObject({ status: 'in_progress', hold_reason: null });
  });

  test('the state machine refuses with the server’s codes', () => {
    expect(refused(pkg(), op('start'))).toMatchObject({
      code: 'WO_INVALID_TRANSITION',
      details: { status: 'in_progress', transition: 'start' },
    });
    const notMine = pkg({ work_orders: [wo({ assignee_id: 'someone' })] });
    expect(refused(notMine, op('hold', { hold_reason: 'parts' }))).toMatchObject({
      code: 'FORBIDDEN',
    });
    const manager = { ...ME, role: 'manager' as const };
    const unassigned = pkg({ work_orders: [wo({ status: 'open', assignee_id: null })] });
    expect(refused(unassigned, op('start'), manager)).toMatchObject({ code: 'WO_NO_ASSIGNEE' });
  });

  test('complete runs the completion rules on the local state', () => {
    const missing = refused(pkg(), op('complete'));
    expect(missing).toMatchObject({
      code: 'WO_COMPLETION_INCOMPLETE',
      details: { missing: ['checklist', 'labor'], checklist_item_ids: [STEP] },
    });
    let p = applied(pkg(), op('set_checklist_result', { item_id: STEP, result: 'n_a' }));
    p = applied(p, op('log_labor', { minutes: 20 }));
    p = applied(p, op('complete', { reason: 'Done.' }));
    expect(p.work_orders[0]).toMatchObject({ status: 'completed' });
    // Labor and photos of other work orders do not count.
    const elsewhere = pkg({
      checklist_items: [],
      events: [{ wo_id: 'other', event_type: 'labor' } as WoEvent],
    });
    expect(refused(elsewhere, op('complete'))).toMatchObject({ details: { missing: ['labor'] } });
  });

  test('corrective work needs failure codes: given ones are kept, stored ones count', () => {
    const corrective = pkg({
      checklist_items: [],
      events: [{ wo_id: WO, event_type: 'labor' } as WoEvent],
      work_orders: [wo({ kind: 'corrective', failure_problem_id: 'p0' })],
    });
    expect(refused(corrective, op('complete'))).toMatchObject({
      details: { missing: ['failure_cause', 'failure_remedy'] },
    });
    const done = applied(
      corrective,
      op('complete', {
        failure_cause_id: '019a8c7e-0000-7000-8000-0000000000c2',
        failure_remedy_id: '019a8c7e-0000-7000-8000-0000000000c3',
      }),
    );
    expect(done.work_orders[0]).toMatchObject({
      failure_problem_id: 'p0',
      failure_cause_id: '019a8c7e-0000-7000-8000-0000000000c2',
      failure_remedy_id: '019a8c7e-0000-7000-8000-0000000000c3',
    });
  });

  test('other work orders are left alone', () => {
    const other = wo({ id: 'other', number: 8 });
    const p = applied(pkg({ work_orders: [wo(), other] }), op('hold', { hold_reason: 'access' }));
    expect(p.work_orders[1]).toBe(other);
  });
});

describe('part use', () => {
  test('a movement in the work order’s site, and its stock goes down everywhere it is shown', () => {
    const o = op('consume_part', { part_id: PART, quantity: 2.5 });
    const p = applied(pkg(), o);
    expect(p.part_movements).toEqual([
      expect.objectContaining({
        id: o.op_id,
        part_id: PART,
        part_code: 'SEAL-20',
        site_id: SITE,
        site_code: 'ALPHA',
        movement_type: 'consume',
        quantity: -2.5,
        wo_id: WO,
        wo_number: 7,
        user_name: 'Tess',
      }),
    ]);
    expect(p.checklist_items).toEqual(pkg().checklist_items);
    expect(p.parts[1]).toEqual(pkg().parts[1]);
    expect(p.parts[0]?.stock.map((s) => [s.site_id, s.on_hand, s.is_low])).toEqual([
      [SITE, 1.5, true],
      [OTHER_SITE, 9, false],
    ]);
    expect(p.asset_parts.map((a) => a.stock?.on_hand ?? null)).toEqual([1.5, null, 1]);
    expect(p.pending_ids).toEqual([o.op_id]);
  });

  test('the negative-stock rule and unknown parts', () => {
    expect(refused(pkg(), op('consume_part', { part_id: PART, quantity: 5 }))).toMatchObject({
      code: 'INSUFFICIENT_STOCK',
      details: { on_hand: 4 },
    });
    const notStocked = pkg();
    (notStocked.parts[0] as Part).stock = [];
    expect(refused(notStocked, op('consume_part', { part_id: PART, quantity: 1 }))).toMatchObject({
      code: 'INSUFFICIENT_STOCK',
      details: { on_hand: 0 },
    });
    const huge = pkg();
    (huge.parts[0] as Part).stock = [stock(SITE, -1e11)];
    huge.settings = { ...huge.settings, inventory: { allow_negative: true } };
    expect(refused(huge, op('consume_part', { part_id: PART, quantity: 99999999 }))).toMatchObject({
      code: 'VALIDATION_FAILED',
    });
    expect(
      refused(
        pkg(),
        op('consume_part', { part_id: '019a8c7e-0000-7000-8000-000000000999', quantity: 1 }),
      ),
    ).toMatchObject({
      code: 'VALIDATION_FAILED',
      details: { issues: [{ path: 'payload.part_id' }] },
    });
  });
});

describe('overlay', () => {
  test('replays pending ops in order; rejected and locally refused ones are skipped', () => {
    const start = op('start');
    const note = op('add_note', { body: 'First.' });
    const rejected = op('add_note', { body: 'Rejected.' });
    const p = overlay(
      pkg({ work_orders: [wo({ status: 'open' })] }),
      [{ op: note }, { op: start }, { op: rejected, rejected: { error: {} } }, { op: start }],
      ME,
    );
    expect(p.work_orders[0]?.status).toBe('in_progress');
    expect(p.events.map((e) => e.id)).toEqual([note.op_id, start.op_id]);
    expect(p.pending_ids).toEqual([note.op_id, start.op_id]);
  });

  test('the stored package is never changed', () => {
    const stored = pkg();
    const before = JSON.stringify(stored);
    overlay(stored, [{ op: op('consume_part', { part_id: PART, quantity: 1 }) }], ME);
    expect(JSON.stringify(stored)).toBe(before);
  });
});
