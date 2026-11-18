// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { DEFAULT_COMPLETION_SETTINGS } from '../../../shared/domain/completion.ts';
import { DEFAULT_INVENTORY_SETTINGS } from '../../../shared/domain/inventory.ts';
import type { UserRole } from '../../../shared/domain/permissions.ts';
import { DEFAULT_WORK_ORDER_SETTINGS } from '../../../shared/domain/workorder.ts';
import type { AssetPart, Part, StockMovement } from '../../../shared/schemas/inventory.ts';
import type { Lookup } from '../../../shared/schemas/lookups.ts';
import type { SyncOp, SyncPull } from '../../../shared/schemas/sync.ts';
import type {
  ChecklistItem,
  WoEvent,
  WorkOrderListItem,
} from '../../../shared/schemas/work-orders.ts';
import { closeOfflineDb } from '../../offline/db.ts';
import { requestSync } from '../../offline/engine.ts';
import { listOutbox } from '../../offline/outbox.ts';
import { type FakeRequest, fakeServer, json, renderApp } from '../../testing.tsx';
import { SITE_A } from '../assets/fake.ts';
import { LABOR_CATEGORY_KEY } from './quick.ts';

const STAMP = '2026-11-15T09:00:00.000Z';
/** The signed-in user of fakeServer(). */
const ME = '019a8c7e-0000-7000-8000-0000000000e1';
const WO_ID = '019a8c7e-0000-7000-8000-0000000000d1';
const ASSET = '019a8c7e-0000-7000-8000-0000000000a9';
const PART = '019a8c7e-0000-7000-8000-0000000000f1';
const MECH: Lookup = {
  id: '019a8c7e-0000-7000-8000-0000000000c1',
  category: 'labor_category',
  code: 'MECH',
  label: 'Mechanical',
  sort_order: 1,
  archived_at: null,
  version: 1,
  created_at: STAMP,
  updated_at: STAMP,
} as Lookup;

function wo(overrides: Partial<WorkOrderListItem> = {}): WorkOrderListItem {
  return {
    id: WO_ID,
    number: 7,
    site_id: SITE_A.id,
    asset_id: ASSET,
    category_id: null,
    request_id: null,
    kind: 'corrective',
    title: 'Replace seal',
    description: 'Drips at the shaft',
    priority: 'high',
    status: 'open',
    hold_reason: null,
    assignee_id: ME,
    planned_start_on: null,
    due_on: '2026-11-01',
    estimated_minutes: null,
    failure_problem_id: null,
    failure_cause_id: null,
    failure_remedy_id: null,
    parent_wo_id: null,
    created_by: ME,
    version: 1,
    created_at: STAMP,
    updated_at: STAMP,
    asset_code: 'P-101',
    asset_name: 'Pump 101',
    assignee_name: 'Test technician',
    parent_number: null,
    ...overrides,
  };
}

function step(id: string, label: string): ChecklistItem {
  return {
    id,
    wo_id: WO_ID,
    sort_order: 1,
    label,
    is_required: true,
    created_at: STAMP,
    updated_at: STAMP,
    result: null,
    value: null,
    result_by_name: null,
    result_at: null,
  };
}

function started(at: string): WoEvent {
  return {
    id: 'e1',
    wo_id: WO_ID,
    user_id: ME,
    user_name: 'Test technician',
    event_type: 'status_change',
    from_status: 'open',
    to_status: 'in_progress',
    hold_reason: null,
    body: null,
    file_id: null,
    minutes: null,
    labor_category_id: null,
    checklist_item_id: null,
    result: null,
    value: null,
    occurred_at: at,
  };
}

const LINKED: AssetPart = {
  part_id: PART,
  code: 'SEAL-20',
  name: 'Shaft seal 20 mm',
  unit_code: 'PCS',
  unit_label: 'Pieces',
  archived_at: null,
  stock: {
    id: 's1',
    site_id: SITE_A.id,
    site_code: 'ALPHA',
    on_hand: 4,
    reorder_point: null,
    is_low: false,
    low_since: null,
    version: 1,
    updated_at: STAMP,
  },
};

/** The linked seal in the catalog, with the same stock. */
const SEAL: Part = {
  id: PART,
  code: 'SEAL-20',
  name: 'Shaft seal 20 mm',
  unit_id: 'u1',
  unit_code: 'PCS',
  unit_label: 'Pieces',
  version: 1,
  archived_at: null,
  created_at: STAMP,
  updated_at: STAMP,
  stock: [LINKED.stock as NonNullable<AssetPart['stock']>],
};

/** A catalog part that is not linked to the asset. */
const BOLT: Part = {
  id: '019a8c7e-0000-7000-8000-0000000000b1',
  code: 'BOLT-M8',
  name: 'Hex bolt M8',
  unit_id: 'u1',
  unit_code: 'PCS',
  unit_label: 'Pieces',
  version: 1,
  archived_at: null,
  created_at: STAMP,
  updated_at: STAMP,
  stock: [{ ...(LINKED.stock as NonNullable<AssetPart['stock']>), on_hand: 12 }],
};

/** The work package GET /sync/pull answers: the work order while it is open and mine. */
function workPackage(
  role: UserRole,
  workOrder: WorkOrderListItem,
  rows: { checklist: ChecklistItem[]; events: WoEvent[]; movements: StockMovement[] },
): SyncPull {
  const mine =
    workOrder.assignee_id === ME && ['open', 'in_progress', 'on_hold'].includes(workOrder.status);
  return {
    server_time: STAMP,
    user: {
      id: ME,
      email: `${role}@example.test`,
      name: `Test ${role}`,
      role,
      site_ids: [SITE_A.id],
      is_password_temporary: false,
    },
    sites: [SITE_A],
    settings: {
      work_orders: DEFAULT_WORK_ORDER_SETTINGS,
      completion: DEFAULT_COMPLETION_SETTINGS,
      inventory: DEFAULT_INVENTORY_SETTINGS,
    },
    work_orders: mine ? [{ ...workOrder }] : [],
    checklist_items: mine ? rows.checklist : [],
    events: mine ? rows.events : [],
    part_movements: mine ? rows.movements : [],
    assets: [],
    asset_parts: [{ ...LINKED, asset_id: ASSET }],
    parts: [SEAL, BOLT],
    lookups: [MECH],
  };
}

/**
 * A fake API around one work order; `answer` may take over any request. `offline`: the work
 * package cannot be fetched (the network is gone; the session check still answers).
 */
function server(
  options: {
    role?: UserRole;
    workOrder?: WorkOrderListItem;
    checklist?: ChecklistItem[];
    events?: WoEvent[];
    movements?: StockMovement[];
    offline?: boolean;
    answer?: (req: FakeRequest) => Response | Promise<Response> | undefined;
  } = {},
) {
  const role = options.role ?? 'technician';
  const workOrder = options.workOrder ?? wo();
  return fakeServer(
    role,
    (req) => {
      const answer = options.answer?.(req);
      if (answer) return answer;
      const { url, method } = req;
      if (url === '/api/v1/sync/pull') {
        if (options.offline) return Promise.reject(new TypeError('Failed to fetch'));
        return json(
          workPackage(role, workOrder, {
            checklist: options.checklist ?? [],
            events: options.events ?? [],
            movements: options.movements ?? [],
          }),
        );
      }
      if (url === '/api/v1/sync/push') {
        const { ops } = req.body as { ops: SyncOp[] };
        for (const op of ops) {
          const status = {
            start: 'in_progress',
            resume: 'in_progress',
            hold: 'on_hold',
            complete: 'completed',
          }[op.type as string];
          if (status) Object.assign(workOrder, { status });
        }
        return json({ results: ops.map((op) => ({ op_id: op.op_id, result: 'applied' })) });
      }
      if (url.startsWith('/api/v1/sites')) return json({ items: [SITE_A], total: 1 });
      if (url.startsWith('/api/v1/lookups?category=labor_category')) {
        return json({ items: [MECH], total: 1 });
      }
      if (url.startsWith('/api/v1/lookups')) return json({ items: [], total: 0 });
      if (url.startsWith('/api/v1/work-orders?')) return json({ items: [workOrder], total: 1 });
      if (url === `/api/v1/assets/${ASSET}/parts`) return json({ items: [LINKED], total: 1 });
      if (url.startsWith('/api/v1/parts?')) return json({ items: [], total: 0 });
      const base = `/api/v1/work-orders/${WO_ID}`;
      if (!url.startsWith(base)) return undefined;
      const rest = url.slice(base.length);
      if (rest === '' && method === 'GET') return json(workOrder);
      if (rest === '/events') return json(options.events ?? []);
      if (rest === '/checklist') return json(options.checklist ?? []);
      if (rest === '/parts' && method === 'GET') {
        return json({ items: options.movements ?? [], total: 0 });
      }
      if (rest === '/transition') {
        const { transition } = req.body as { transition: string };
        Object.assign(workOrder, {
          status:
            { start: 'in_progress', resume: 'in_progress', complete: 'completed' }[transition] ??
            workOrder.status,
        });
        return json(workOrder);
      }
      if (rest === '/labor' || rest === '/notes') return json({}, 201);
      if (rest.startsWith('/checklist/')) return json({});
      if (rest === '/parts' && method === 'POST') return json({}, 201);
      return undefined;
    },
    { siteIds: [SITE_A.id] },
  );
}

/** Every op pushed to /sync/push, in order, each op_id once (a re-push is the same op). */
function pushedOps(requests: FakeRequest[]): SyncOp[] {
  const seen = new Set<string>();
  return requests
    .filter((r) => r.url === '/api/v1/sync/push')
    .flatMap((r) => (r.body as { ops: SyncOp[] }).ops)
    .filter((op) => !seen.has(op.op_id) && seen.add(op.op_id) !== undefined);
}

/**
 * The pushed ops that do what `suffix` of the online route did, each as that route's body:
 * `/transition`, `/<step>/result`, `/notes`, `/labor`, `<wo>/parts`.
 */
function posts(requests: FakeRequest[], suffix: string): { body: Record<string, unknown> }[] {
  return pushedOps(requests).flatMap((op) => {
    const { item_id, ...payload } = op.payload as Record<string, unknown>;
    const body = { op_id: op.op_id, ...payload };
    const match =
      (suffix === '/transition' && ['start', 'hold', 'resume', 'complete'].includes(op.type)) ||
      (suffix === `/${item_id}/result` && op.type === 'set_checklist_result') ||
      (suffix === '/notes' && op.type === 'add_note') ||
      (suffix === '/labor' && op.type === 'log_labor') ||
      (suffix.endsWith('/parts') && op.type === 'consume_part');
    if (!match) return [];
    if (op.type === 'consume_part') return [{ body: { ...body, movement_type: 'consume' } }];
    if (suffix === '/transition')
      return [{ body: { op_id: op.op_id, transition: op.type, ...payload } }];
    return [{ body }];
  });
}

beforeEach(async () => {
  localStorage.clear();
  // A device with nothing stored yet.
  await closeOfflineDb();
  vi.stubGlobal('indexedDB', new IDBFactory());
});
afterEach(async () => {
  cleanup();
  await closeOfflineDb();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('my work', () => {
  test('each card opens the execute screen and overdue work says so', async () => {
    const requests = server();
    renderApp('/my-work');
    const link = await screen.findByRole('link', { name: /Replace seal/ });
    expect(link.getAttribute('href')).toBe(`/my-work/${WO_ID}`);
    expect(await within(link).findByText(/Overdue/)).toBeTruthy();
    expect(requests.some((r) => r.url === '/api/v1/sync/pull')).toBe(true);
  });

  test('nothing on this device and no connection: says so', async () => {
    server({ offline: true });
    renderApp('/my-work');
    expect(await screen.findByText(/isn’t on this device yet/)).toBeTruthy();
  });

  test('the stored work is shown when the work package cannot be fetched', async () => {
    server({ checklist: [step('s1', 'Check the seal')] });
    renderApp('/my-work');
    await screen.findByRole('link', { name: /Replace seal/ });
    cleanup();
    // The page is opened again without a connection: the store answers.
    const requests = server({ offline: true });
    renderApp('/my-work');
    fireEvent.click(await screen.findByRole('link', { name: /Replace seal/ }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Replace seal' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'OK: Check the seal' })).toBeTruthy();
    const others = requests.filter(
      (r) =>
        !['/api/v1/auth/me', '/api/v1/sync/pull'].includes(r.url) &&
        // The app shell's notification bell, not the technician screens.
        !r.url.startsWith('/api/v1/notifications'),
    );
    expect(others).toEqual([]);
  });
});

describe('the execute screen', () => {
  test('shows the work and starts it with the big button, then offers hold and complete', async () => {
    const requests = server();
    renderApp(`/my-work/${WO_ID}`);
    expect(await screen.findByRole('heading', { level: 1, name: 'Replace seal' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'P-101 · Pump 101' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Full details' }).getAttribute('href')).toBe(
      `/work-orders/${WO_ID}`,
    );
    const bar = screen.getByRole('toolbar', { name: 'Work order actions' });
    fireEvent.click(within(bar).getByRole('button', { name: 'Start' }));
    await within(bar).findByRole('button', { name: 'Complete' });
    expect(within(bar).getByRole('button', { name: 'Put on hold' })).toBeTruthy();
    await waitFor(() =>
      expect(posts(requests, '/transition')[0]?.body).toEqual({
        op_id: expect.any(String),
        transition: 'start',
      }),
    );
  });

  test('hold asks for its reason; complete opens the completion check', async () => {
    server({ workOrder: wo({ status: 'in_progress' }) });
    renderApp(`/my-work/${WO_ID}`);
    const bar = await screen.findByRole('toolbar', { name: 'Work order actions' });
    fireEvent.click(within(bar).getByRole('button', { name: 'Put on hold' }));
    const hold = await screen.findByRole('dialog', { name: /Put on hold/ });
    expect(within(hold).getByText('Waiting for parts')).toBeTruthy();
    fireEvent.click(within(hold).getByRole('button', { name: 'Cancel' }));
    fireEvent.click(within(bar).getByRole('button', { name: 'Complete' }));
    expect(await screen.findByRole('dialog', { name: /Complete: WO-000007/ })).toBeTruthy();
  });

  test('without a connection a step shows at once and is sent later, once', async () => {
    let offline = true;
    const requests = server({
      answer: (req) =>
        req.url === '/api/v1/sync/push' && offline
          ? Promise.reject(new TypeError('Failed to fetch'))
          : undefined,
    });
    renderApp(`/my-work/${WO_ID}`);
    const bar = await screen.findByRole('toolbar', { name: 'Work order actions' });
    fireEvent.click(within(bar).getByRole('button', { name: 'Start' }));
    // Applied on the device: the next steps are offered without the server.
    expect(await within(bar).findByRole('button', { name: 'Complete' })).toBeTruthy();
    expect(within(bar).queryByRole('alert')).toBeNull();
    await waitFor(() => expect(requests.some((r) => r.url === '/api/v1/sync/push')).toBe(true));
    expect(await listOutbox()).toHaveLength(1);
    offline = false;
    requestSync();
    await waitFor(async () => expect(await listOutbox()).toEqual([]));
    const sent = requests.filter((r) => r.url === '/api/v1/sync/push');
    const ids = sent.map((r) => (r.body as { ops: SyncOp[] }).ops.map((op) => op.op_id));
    expect(ids).toEqual([ids[0], ids[0]]);
    expect(posts(requests, '/transition')).toHaveLength(1);
  });

  test('a step the local rules refuse is not queued and says why', async () => {
    // A corrective work order without labor: completion is checked on the device.
    server({ workOrder: wo({ status: 'in_progress' }) });
    renderApp(`/my-work/${WO_ID}`);
    const bar = await screen.findByRole('toolbar', { name: 'Work order actions' });
    fireEvent.click(within(bar).getByRole('button', { name: 'Complete' }));
    const dialog = await screen.findByRole('dialog', { name: /Complete: WO-000007/ });
    expect(
      (within(dialog).getByRole('button', { name: 'Complete' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(await listOutbox()).toEqual([]);
  });

  test('someone who may not execute it gets the full page', async () => {
    server({ workOrder: wo({ assignee_id: 'someone-else' }) });
    const router = renderApp(`/my-work/${WO_ID}`);
    await waitFor(() => expect(router.state.location.pathname).toBe(`/work-orders/${WO_ID}`));
  });

  test('a closed work order goes to the full page', async () => {
    server({ workOrder: wo({ status: 'verified' }) });
    const router = renderApp(`/my-work/${WO_ID}`);
    await waitFor(() => expect(router.state.location.pathname).toBe(`/work-orders/${WO_ID}`));
  });

  test('a work order that is not in my work package goes to the full page', async () => {
    server();
    const other = '019a8c7e-0000-7000-8000-0000000000ff';
    const router = renderApp(`/my-work/${other}`);
    await waitFor(() => expect(router.state.location.pathname).toBe(`/work-orders/${other}`));
  });

  test('opened offline with nothing stored: says so, with the way back', async () => {
    server({ offline: true });
    renderApp(`/my-work/${WO_ID}`);
    expect(await screen.findByRole('heading', { name: /isn’t on this device yet/ })).toBeTruthy();
    expect(within(screen.getByRole('main')).getByRole('link', { name: 'My work' })).toBeTruthy();
  });

  test('a long description opens and closes', async () => {
    server();
    renderApp(`/my-work/${WO_ID}`);
    const more = await screen.findByRole('button', { name: 'Show more' });
    fireEvent.click(more);
    expect(screen.getByRole('button', { name: 'Show less' }).getAttribute('aria-expanded')).toBe(
      'true',
    );
  });

  test('after completing, it shows who completed it and the way back', async () => {
    const labor: WoEvent = {
      ...started(STAMP),
      id: 'l1',
      event_type: 'labor',
      from_status: null,
      to_status: null,
      minutes: 30,
    };
    const requests = server({
      workOrder: wo({ status: 'in_progress', kind: 'preventive' }),
      events: [started(STAMP), labor],
    });
    renderApp(`/my-work/${WO_ID}`);
    const bar = await screen.findByRole('toolbar', { name: 'Work order actions' });
    fireEvent.click(within(bar).getByRole('button', { name: 'Complete' }));
    const dialog = await screen.findByRole('dialog', { name: /Complete: WO-000007/ });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Complete' }));
    // Completed work leaves the work package; the screen keeps what it showed.
    const done = await screen.findByText(/Completed by Test technician/);
    expect(within(done).getByRole('link', { name: 'My work' })).toBeTruthy();
    await waitFor(() =>
      expect(requests.filter((r) => r.url === '/api/v1/sync/pull').length).toBeGreaterThan(1),
    );
    expect(screen.getByText(/Completed by Test technician/)).toBeTruthy();
  });
});

describe('checklist and notes', () => {
  test('one tap records a result; Not OK starts a note about the step', async () => {
    const requests = server({ checklist: [step('s1', 'Check the seal')] });
    renderApp(`/my-work/${WO_ID}`);
    expect(await screen.findByText('Required steps done: 0 of 1')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'OK: Check the seal' }));
    await waitFor(() => expect(posts(requests, '/s1/result')).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: 'Not OK: Check the seal' }));
    await waitFor(() => expect(posts(requests, '/s1/result')).toHaveLength(2));
    expect(posts(requests, '/s1/result').map((r) => (r.body as { result: string }).result)).toEqual(
      ['ok', 'not_ok'],
    );
    const box = screen.getByRole('textbox', { name: 'Note' }) as HTMLTextAreaElement;
    expect(box.value).toBe('Check the seal: Not OK – ');
    expect(document.activeElement).toBe(box);
  });

  test('a measured value is sent with the number pad entry', async () => {
    const requests = server({ checklist: [step('s1', 'Pressure')] });
    renderApp(`/my-work/${WO_ID}`);
    fireEvent.change(await screen.findByLabelText('Value: Pressure'), {
      target: { value: '4.5' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save value: Pressure' }));
    await waitFor(() =>
      expect(posts(requests, '/s1/result')[0]?.body).toEqual({
        op_id: expect.any(String),
        result: 'value',
        value: 4.5,
      }),
    );
  });

  test('a result tapped without a connection counts at once', async () => {
    server({
      checklist: [step('s1', 'Check the seal')],
      answer: (req) =>
        req.url === '/api/v1/sync/push'
          ? Promise.reject(new TypeError('Failed to fetch'))
          : undefined,
    });
    renderApp(`/my-work/${WO_ID}`);
    expect(await screen.findByText('Required steps done: 0 of 1')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'N/A: Check the seal' }));
    expect(await screen.findByText('Required steps done: 1 of 1')).toBeTruthy();
    expect((await listOutbox()).map((e) => e.op.type)).toEqual(['set_checklist_result']);
  });

  test('quick phrases fill the note, which is sent once', async () => {
    const requests = server();
    renderApp(`/my-work/${WO_ID}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Waiting for parts.' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cleaned and inspected.' }));
    const box = screen.getByRole('textbox', { name: 'Note' }) as HTMLTextAreaElement;
    expect(box.value).toBe('Waiting for parts.\nCleaned and inspected.');
    fireEvent.change(box, { target: { value: `${box.value} Seal replaced.` } });
    fireEvent.click(screen.getByRole('button', { name: 'Add note' }));
    expect(await screen.findByText('Note added.')).toBeTruthy();
    expect(box.value).toBe('');
    await waitFor(() =>
      expect(posts(requests, '/notes')).toEqual([
        {
          body: {
            op_id: expect.any(String),
            body: 'Waiting for parts.\nCleaned and inspected. Seal replaced.',
          },
        },
      ]),
    );
  });

  test('a note the server refuses is kept on the device with why, never lost', async () => {
    server({
      answer: (req) => {
        if (req.url !== '/api/v1/sync/push') return undefined;
        const { ops } = req.body as { ops: SyncOp[] };
        return json({
          results: ops.map((op) => ({
            op_id: op.op_id,
            result: 'rejected',
            error: { code: 'WO_CLOSED', message: 'Closed.', details: {} },
            work_order: { ...wo(), status: 'cancelled' },
          })),
        });
      },
    });
    renderApp(`/my-work/${WO_ID}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Done as planned.' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add note' }));
    expect(await screen.findByText('Note added.')).toBeTruthy();
    await waitFor(async () =>
      expect((await listOutbox())[0]?.rejected?.error.code).toBe('WO_CLOSED'),
    );
    const [kept] = await listOutbox();
    expect(kept?.op.payload).toEqual({ body: 'Done as planned.' });
  });
});

describe('labor', () => {
  test('one tap logs minutes with the remembered category, which is changed on the screen', async () => {
    localStorage.setItem(LABOR_CATEGORY_KEY, MECH.id);
    const requests = server();
    renderApp(`/my-work/${WO_ID}`);
    const category = (await screen.findByLabelText('Labor category')) as HTMLSelectElement;
    await waitFor(() => expect(category.value).toBe(MECH.id));
    fireEvent.click(screen.getByRole('button', { name: 'Log 30 min' }));
    expect(await screen.findByText('Logged 30 min.')).toBeTruthy();
    await waitFor(() =>
      expect(posts(requests, '/labor')[0]?.body).toEqual({
        op_id: expect.any(String),
        minutes: 30,
        labor_category_id: MECH.id,
      }),
    );
    fireEvent.change(category, { target: { value: '' } });
    expect(localStorage.getItem(LABOR_CATEGORY_KEY)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Log 1 h' }));
    await waitFor(() => expect(posts(requests, '/labor')).toHaveLength(2));
    expect(posts(requests, '/labor')[1]?.body).toEqual({ op_id: expect.any(String), minutes: 60 });
  });

  test('"Since start" logs the time since I started, rounded up to 5 minutes', async () => {
    const start = new Date(Date.now() - 22 * 60_000).toISOString();
    const requests = server({ workOrder: wo({ status: 'in_progress' }), events: [started(start)] });
    renderApp(`/my-work/${WO_ID}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Since start: 25 min' }));
    await waitFor(() => expect(posts(requests, '/labor')[0]?.body).toMatchObject({ minutes: 25 }));
  });

  test('"Other…" takes any whole number of minutes', async () => {
    const requests = server();
    renderApp(`/my-work/${WO_ID}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Other…' }));
    const minutes = screen.getByLabelText('Minutes');
    const submit = screen.getByRole('button', { name: 'Log time' });
    fireEvent.change(minutes, { target: { value: '2000' } });
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(minutes, { target: { value: '7' } });
    fireEvent.click(submit);
    await waitFor(() => expect(posts(requests, '/labor')[0]?.body).toMatchObject({ minutes: 7 }));
    expect(screen.queryByLabelText('Minutes')).toBeNull();
  });

  test('labor logged without a connection is in the total at once', async () => {
    server({
      answer: (req) =>
        req.url === '/api/v1/sync/push'
          ? Promise.reject(new TypeError('Failed to fetch'))
          : undefined,
    });
    renderApp(`/my-work/${WO_ID}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Log 15 min' }));
    expect(await screen.findByText('Logged 15 min.')).toBeTruthy();
    expect(await screen.findByText('Total: 15 min')).toBeTruthy();
  });
});

describe('parts', () => {
  test("the asset's parts come first; the stepper sets the quantity before Use", async () => {
    const requests = server();
    renderApp(`/my-work/${WO_ID}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Use part' }));
    fireEvent.click(await screen.findByRole('button', { name: /SEAL-20 — Shaft seal 20 mm/ }));
    const quantity = screen.getByLabelText('Quantity (PCS)') as HTMLInputElement;
    expect(quantity.value).toBe('1');
    const less = screen.getByRole('button', { name: 'One less' }) as HTMLButtonElement;
    expect(less.disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'One more' }));
    fireEvent.click(screen.getByRole('button', { name: 'One more' }));
    fireEvent.click(less);
    expect(quantity.value).toBe('2');
    fireEvent.click(screen.getByRole('button', { name: 'Use' }));
    await waitFor(() =>
      expect(posts(requests, `${WO_ID}/parts`)[0]?.body).toEqual({
        op_id: expect.any(String),
        part_id: PART,
        movement_type: 'consume',
        quantity: 2,
      }),
    );
    expect(await screen.findByRole('button', { name: 'Use part' })).toBeTruthy();
  });

  test('a search finds other parts in the stored catalog; Cancel closes the picker', async () => {
    server();
    renderApp(`/my-work/${WO_ID}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Use part' }));
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'bolt' } });
    expect(await screen.findByRole('button', { name: /BOLT-M8 — Hex bolt M8/ })).toBeTruthy();
    expect(screen.getByText(/12 PCS/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'pump' } });
    expect(await screen.findByText('No parts found.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByLabelText('Search')).toBeNull();
  });

  test('used parts can be returned; a refused use explains why', async () => {
    const used: StockMovement = {
      id: 'm1',
      part_id: PART,
      part_code: 'SEAL-20',
      part_name: 'Shaft seal 20 mm',
      unit_code: 'PCS',
      site_id: SITE_A.id,
      site_code: 'ALPHA',
      movement_type: 'consume',
      quantity: -2,
      reason: null,
      wo_id: WO_ID,
      wo_number: 7,
      user_id: ME,
      user_name: 'Test technician',
      occurred_at: STAMP,
      created_at: STAMP,
    };
    server({
      movements: [used],
    });
    renderApp(`/my-work/${WO_ID}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Return SEAL-20' }));
    expect(await screen.findByRole('dialog', { name: /Return SEAL-20/ })).toBeTruthy();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Use part' }));
    fireEvent.click(await screen.findByRole('button', { name: /SEAL-20 — Shaft seal 20 mm/ }));
    // More than the 4 in stock: refused on the device, as the server would.
    fireEvent.change(screen.getByLabelText('Quantity (PCS)'), { target: { value: '9' } });
    fireEvent.click(screen.getByRole('button', { name: 'Use' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(await listOutbox()).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Choose another part' }));
    expect(screen.getByLabelText('Search')).toBeTruthy();
  });
});
