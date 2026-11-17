// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { UserRole } from '../../../shared/domain/permissions.ts';
import type { AssetPart, StockMovement } from '../../../shared/schemas/inventory.ts';
import type { Lookup } from '../../../shared/schemas/lookups.ts';
import type {
  ChecklistItem,
  WoEvent,
  WorkOrderListItem,
} from '../../../shared/schemas/work-orders.ts';
import { apiError, type FakeRequest, fakeServer, json, renderApp } from '../../testing.tsx';
import { SITE_A } from '../assets/fake.ts';
import { LABOR_CATEGORY_KEY } from './quick.ts';

const STAMP = '2026-11-15T09:00:00.000Z';
/** The signed-in user of fakeServer(). */
const ME = '019a8c7e-0000-7000-8000-0000000000e1';
const WO_ID = '019a8c7e-0000-7000-8000-0000000000d1';
const ASSET = '019a8c7e-0000-7000-8000-0000000000a9';
const PART = '019a8c7e-0000-7000-8000-0000000000p1';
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

/** A fake API around one work order; `answer` may take over any request. */
function server(
  options: {
    role?: UserRole;
    workOrder?: WorkOrderListItem;
    checklist?: ChecklistItem[];
    events?: WoEvent[];
    movements?: StockMovement[];
    answer?: (req: FakeRequest) => Response | undefined;
  } = {},
) {
  const workOrder = options.workOrder ?? wo();
  return fakeServer(
    options.role ?? 'technician',
    (req) => {
      const answer = options.answer?.(req);
      if (answer) return answer;
      const { url, method } = req;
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
          status: { start: 'in_progress', resume: 'in_progress' }[transition] ?? workOrder.status,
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

const posts = (requests: FakeRequest[], suffix: string) =>
  requests.filter((r) => r.method === 'POST' && r.url.endsWith(suffix));

beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  cleanup();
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
    expect(
      requests.some((r) => r.url.includes('assignee_id=me&status=open,in_progress,on_hold')),
    ).toBe(true);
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
    expect(posts(requests, '/transition')[0]?.body).toEqual({
      op_id: expect.any(String),
      transition: 'start',
    });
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

  test('a failed status step shows why and keeps its op_id for the next tap', async () => {
    let fail = true;
    const requests = server({
      answer: (req) => {
        if (req.url.endsWith('/transition') && fail) {
          fail = false;
          return apiError(409, 'WO_INVALID_TRANSITION');
        }
        return undefined;
      },
    });
    renderApp(`/my-work/${WO_ID}`);
    const bar = await screen.findByRole('toolbar', { name: 'Work order actions' });
    fireEvent.click(within(bar).getByRole('button', { name: 'Start' }));
    expect(await within(bar).findByRole('alert')).toBeTruthy();
    fireEvent.click(within(bar).getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(posts(requests, '/transition')).toHaveLength(2));
    const [first, second] = posts(requests, '/transition') as [FakeRequest, FakeRequest];
    expect((second.body as { op_id: string }).op_id).toBe((first.body as { op_id: string }).op_id);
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

  test('an unknown work order says so', async () => {
    fakeServer('technician', () => apiError(404, 'NOT_FOUND'), { siteIds: [SITE_A.id] });
    renderApp(`/my-work/${WO_ID}`);
    expect(await screen.findByRole('heading', { name: 'Work order not found' })).toBeTruthy();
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

  test('completed work shows who completed it and the way back', async () => {
    server({
      workOrder: wo({ status: 'completed' }),
      events: [{ ...started(STAMP), id: 'c1', to_status: 'completed' }],
    });
    renderApp(`/my-work/${WO_ID}`);
    const done = await screen.findByText(/Completed by Test technician/);
    expect(within(done).getByRole('link', { name: 'My work' })).toBeTruthy();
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

  test('a failed result can be retried with the same op_id', async () => {
    let fail = true;
    const requests = server({
      checklist: [step('s1', 'Check the seal')],
      answer: (req) => {
        if (req.url.endsWith('/result') && fail) {
          fail = false;
          return apiError(409, 'WO_CLOSED');
        }
        return undefined;
      },
    });
    renderApp(`/my-work/${WO_ID}`);
    fireEvent.click(await screen.findByRole('button', { name: 'N/A: Check the seal' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(posts(requests, '/s1/result')).toHaveLength(2));
    const [a, b] = posts(requests, '/s1/result') as [FakeRequest, FakeRequest];
    expect((b.body as { op_id: string }).op_id).toBe((a.body as { op_id: string }).op_id);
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
    expect(posts(requests, '/notes')[0]?.body).toEqual({
      op_id: expect.any(String),
      body: 'Waiting for parts.\nCleaned and inspected. Seal replaced.',
    });
  });

  test('a failed note stays in the box and shows why', async () => {
    server({
      answer: (req) => (req.url.endsWith('/notes') ? apiError(409, 'WO_CLOSED') : undefined),
    });
    renderApp(`/my-work/${WO_ID}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Done as planned.' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add note' }));
    expect(await screen.findByText(/closed/i)).toBeTruthy();
    expect((screen.getByRole('textbox', { name: 'Note' }) as HTMLTextAreaElement).value).toBe(
      'Done as planned.',
    );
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
    expect(posts(requests, '/labor')[0]?.body).toEqual({
      op_id: expect.any(String),
      minutes: 30,
      labor_category_id: MECH.id,
    });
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

  test('a failed entry is retried with the same op_id, never logged twice', async () => {
    let fail = true;
    const requests = server({
      answer: (req) => {
        if (req.url.endsWith('/labor') && fail) {
          fail = false;
          return apiError(500, 'INTERNAL');
        }
        return undefined;
      },
    });
    renderApp(`/my-work/${WO_ID}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Log 15 min' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Logged 15 min.')).toBeTruthy();
    const [a, b] = posts(requests, '/labor') as [FakeRequest, FakeRequest];
    expect((b.body as { op_id: string }).op_id).toBe((a.body as { op_id: string }).op_id);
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

  test('a search finds other parts; Cancel closes the picker', async () => {
    const requests = server();
    renderApp(`/my-work/${WO_ID}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Use part' }));
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'bolt' } });
    await waitFor(() =>
      expect(requests.some((r) => r.url.includes('/parts?limit=20&q=bolt'))).toBe(true),
    );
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
      answer: (req) =>
        req.method === 'POST' && req.url.endsWith(`${WO_ID}/parts`)
          ? apiError(409, 'INSUFFICIENT_STOCK', { on_hand: 0 })
          : undefined,
    });
    renderApp(`/my-work/${WO_ID}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Return SEAL-20' }));
    expect(await screen.findByRole('dialog', { name: /Return SEAL-20/ })).toBeTruthy();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Use part' }));
    fireEvent.click(await screen.findByRole('button', { name: /SEAL-20 — Shaft seal 20 mm/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Use' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Choose another part' }));
    expect(screen.getByLabelText('Search')).toBeTruthy();
  });
});
