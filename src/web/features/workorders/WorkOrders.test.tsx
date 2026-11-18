// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { UserRole } from '../../../shared/domain/permissions.ts';
import type { StockMovement } from '../../../shared/schemas/inventory.ts';
import type {
  ChecklistItem,
  WoEvent,
  WorkOrderListItem,
} from '../../../shared/schemas/work-orders.ts';
import { PhotoReadError, resizePhoto } from '../../lib/image.ts';
import { type FakeRequest, fakeServer, json, renderApp } from '../../testing.tsx';
import { SITE_A } from '../assets/fake.ts';

// jsdom has no canvas: resizing is replaced by a small JPEG (its logic is in image.test.ts).
vi.mock('../../lib/image.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/image.ts')>()),
  resizePhoto: vi.fn(
    async () => new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], { type: 'image/jpeg' }),
  ),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const STAMP = '2026-11-15T09:00:00.000Z';
const ME = '019a8c7e-0000-7000-8000-0000000000e1';
const TOM = { id: '019a8c7e-0000-7000-8000-0000000000f1', name: 'Tom Tech' };

function wo(overrides: Partial<WorkOrderListItem> = {}): WorkOrderListItem {
  return {
    id: '019a8c7e-0000-7000-8000-0000000000d1',
    number: 7,
    site_id: SITE_A.id,
    asset_id: null,
    category_id: null,
    request_id: null,
    kind: 'corrective',
    title: 'Replace seal',
    description: 'Drips at the shaft',
    priority: 'high',
    status: 'open',
    hold_reason: null,
    assignee_id: TOM.id,
    planned_start_on: '2026-11-16',
    due_on: '2026-11-20',
    estimated_minutes: 90,
    failure_problem_id: null,
    failure_cause_id: null,
    failure_remedy_id: null,
    parent_wo_id: null,
    created_by: ME,
    version: 1,
    created_at: STAMP,
    updated_at: STAMP,
    asset_code: null,
    asset_name: null,
    assignee_name: TOM.name,
    parent_number: null,
    ...overrides,
  };
}

function item(id: string, label: string, sort_order: number): ChecklistItem {
  return {
    id,
    wo_id: wo().id,
    sort_order,
    label,
    is_required: false,
    created_at: STAMP,
    updated_at: STAMP,
    result: null,
    value: null,
    result_by_name: null,
    result_at: null,
  };
}

/** A fake API around one work order (changed in place), its checklist and events. */
function woServer(
  role: UserRole,
  options: {
    workOrders?: WorkOrderListItem[];
    checklist?: ChecklistItem[];
    events?: WoEvent[];
    extra?: (req: FakeRequest) => Response | undefined;
  } = {},
) {
  const workOrders = options.workOrders ?? [wo()];
  const checklist = options.checklist ?? [];
  const events = options.events ?? [];
  return fakeServer(
    role,
    (req) => {
      const answer = options.extra?.(req);
      if (answer) return answer;
      const { url, method } = req;
      if (url.startsWith('/api/v1/sites')) return json({ items: [SITE_A], total: 1 });
      if (url.startsWith('/api/v1/lookups')) return json({ items: [], total: 0 });
      if (url.startsWith('/api/v1/work-orders/assignees')) return json([TOM]);
      if (url.startsWith('/api/v1/work-orders?')) {
        const parent = new URL(url, 'http://test').searchParams.get('parent_wo_id');
        const items = parent ? workOrders.filter((w) => w.parent_wo_id === parent) : workOrders;
        return json({ items, total: items.length });
      }
      if (url === '/api/v1/work-orders' && method === 'POST') {
        return json(wo({ id: 'new-wo', title: (req.body as { title: string }).title }), 201);
      }
      const found = workOrders.find((w) => url.startsWith(`/api/v1/work-orders/${w.id}`));
      if (!found) return undefined;
      const rest = url.slice(`/api/v1/work-orders/${found.id}`.length);
      if (rest === '' && method === 'GET') return json(found);
      if (rest === '' && method === 'PATCH') {
        Object.assign(found, req.body, { version: found.version + 1 });
        return json(found);
      }
      if (rest === '/events') return json(events);
      if (rest === '/checklist' && method === 'GET') return json(checklist);
      if (rest === '/checklist' && method === 'POST') {
        const body = req.body as { label: string; is_required: boolean };
        checklist.push({
          ...item(`i${checklist.length}`, body.label, checklist.length + 1),
          is_required: body.is_required,
        });
        return json(checklist.at(-1), 201);
      }
      if (rest === '/checklist/order') {
        const ids = (req.body as { item_ids: string[] }).item_ids;
        checklist.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
        return json(checklist);
      }
      if (rest.startsWith('/checklist/') && method === 'PATCH') {
        const target = checklist.find((i) => rest.endsWith(i.id));
        if (target) Object.assign(target, req.body);
        return json(target);
      }
      if (rest === '/transition') {
        const { transition, hold_reason } = req.body as {
          transition: string;
          hold_reason?: string;
        };
        const to = { start: 'in_progress', hold: 'on_hold', cancel: 'cancelled' }[transition];
        Object.assign(found, { status: to, hold_reason: hold_reason ?? null });
        return json(found);
      }
      if (rest === '/notes') return json({}, 201);
      // The Parts panel (M7): nothing used unless a test answers it through `extra`.
      if (rest === '/parts' && method === 'GET') return json({ items: [], total: 0 });
      return undefined;
    },
    { siteIds: [SITE_A.id] },
  );
}

describe('the backlog', () => {
  test('opens on unfinished work, most urgent first; filters go to the API and the exports', async () => {
    const requests = woServer('manager', {
      workOrders: [
        wo(),
        wo({
          id: 'w2',
          number: 8,
          title: 'Unassigned job',
          assignee_id: null,
          assignee_name: null,
        }),
      ],
    });
    renderApp('/work-orders');
    expect(await screen.findByRole('link', { name: 'WO-000007' })).toBeTruthy();
    expect(screen.getByRole('cell', { name: 'Tom Tech' })).toBeTruthy();
    expect(screen.getByRole('cell', { name: 'Unassigned' })).toBeTruthy();
    expect(requests.some((r) => r.url.includes('status=open%2Cin_progress%2Con_hold'))).toBe(true);

    fireEvent.change(screen.getByLabelText('Priority'), { target: { value: 'critical' } });
    await waitFor(() =>
      expect(requests.some((r) => r.url.includes('priority=critical'))).toBe(true),
    );
    const csv = screen.getByRole('link', { name: /CSV/ });
    expect(csv.getAttribute('href')).toContain('priority=critical');
    expect(csv.getAttribute('href')).toContain('format=csv');
  });

  test('a manager creates planned work and lands on it', async () => {
    const requests = woServer('manager', { workOrders: [] });
    const router = renderApp('/work-orders');
    fireEvent.click(await screen.findByRole('button', { name: 'New work order' }));
    const dialog = screen.getByRole('dialog', { name: 'New work order' });
    fireEvent.change(within(dialog).getByLabelText('Title'), {
      target: { value: 'Leak in hall 2' },
    });
    fireEvent.change(within(dialog).getByLabelText('Priority'), { target: { value: 'critical' } });
    await within(dialog).findByRole('option', { name: 'Tom Tech' });
    fireEvent.change(within(dialog).getByLabelText('Assigned to'), { target: { value: TOM.id } });
    fireEvent.change(within(dialog).getByLabelText('Planned start'), {
      target: { value: '2026-11-17' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/work-orders/new-wo'));
    expect(requests.find((r) => r.method === 'POST')?.body).toEqual({
      op_id: expect.any(String),
      site_id: SITE_A.id,
      kind: 'corrective',
      title: 'Leak in hall 2',
      description: '',
      asset_id: null,
      category_id: null,
      priority: 'critical',
      assignee_id: TOM.id,
      planned_start_on: '2026-11-17',
      due_on: null,
      estimated_minutes: null,
    });
  });

  test('a technician creates corrective work without planning fields', async () => {
    const requests = woServer('technician', { workOrders: [] });
    renderApp('/work-orders');
    fireEvent.click(await screen.findByRole('button', { name: 'New work order' }));
    const dialog = screen.getByRole('dialog', { name: 'New work order' });
    expect(within(dialog).queryByLabelText('Priority')).toBeNull();
    expect(within(dialog).queryByLabelText('Assigned to')).toBeNull();
    expect(within(dialog).queryByLabelText('Kind')).toBeNull();
    fireEvent.change(within(dialog).getByLabelText('Title'), { target: { value: 'Noisy fan' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(requests.some((r) => r.method === 'POST')).toBe(true));
    expect(Object.keys(requests.find((r) => r.method === 'POST')?.body as object).sort()).toEqual([
      'asset_id',
      'category_id',
      'description',
      'kind',
      'op_id',
      'site_id',
      'title',
    ]);
  });

  test('the week calendar shows planned work by day; weeks can be paged', async () => {
    const requests = woServer('manager', { workOrders: [wo()] });
    renderApp('/work-orders?view=calendar&week=2026-11-18');
    expect(await screen.findByRole('heading', { name: 'Week of Nov 16, 2026' })).toBeTruthy();
    const monday = (await screen.findByRole('heading', { name: 'Nov 16, 2026' })).closest(
      'li',
    ) as HTMLElement;
    expect(await within(monday).findByText('Replace seal')).toBeTruthy();
    expect(
      requests.some((r) => r.url.includes('planned_from=2026-11-16&planned_to=2026-11-22')),
    ).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Next week' }));
    expect(await screen.findByRole('heading', { name: 'Week of Nov 23, 2026' })).toBeTruthy();
  });
});

describe('a work order', () => {
  test('details, actions for a manager, and an edit that sends only what changed', async () => {
    const requests = woServer('manager');
    renderApp(`/work-orders/${wo().id}`);
    expect(await screen.findByRole('heading', { level: 1, name: 'Replace seal' })).toBeTruthy();
    expect(screen.getByText('WO-000007')).toBeTruthy();
    expect(screen.getByText('90 min')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Print report (PDF)' }).getAttribute('href')).toBe(
      `/api/v1/work-orders/${wo().id}/report.pdf`,
    );
    for (const name of ['Start', 'Cancel work order', 'Edit']) {
      expect(screen.getByRole('button', { name })).toBeTruthy();
    }
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const dialog = screen.getByRole('dialog', { name: 'Edit WO-000007' });
    fireEvent.change(within(dialog).getByLabelText('Due'), { target: { value: '2026-11-25' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(requests.find((r) => r.method === 'PATCH')?.body).toEqual({
        version: 1,
        due_on: '2026-11-25',
      }),
    );
  });

  test('start goes straight through; hold asks for its reason', async () => {
    // The signed-in technician is the assignee.
    const requests = woServer('technician', {
      workOrders: [wo({ assignee_id: ME, assignee_name: 'Test technician' })],
    });
    renderApp(`/work-orders/${wo().id}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Start' }));
    expect(await screen.findByRole('button', { name: 'Put on hold' })).toBeTruthy();
    expect(requests.find((r) => r.url.endsWith('/transition'))?.body).toEqual({
      op_id: expect.any(String),
      transition: 'start',
    });
    // Technicians do not plan.
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Put on hold' }));
    const dialog = screen.getByRole('dialog', { name: 'Put on hold: WO-000007' });
    const confirm = within(dialog).getByRole('button', {
      name: 'Put on hold',
    }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.click(within(dialog).getByLabelText('Waiting for parts'));
    fireEvent.click(confirm);
    expect(await screen.findAllByText('Pending parts')).not.toHaveLength(0);
    expect(requests.filter((r) => r.url.endsWith('/transition')).at(-1)?.body).toEqual({
      op_id: expect.any(String),
      transition: 'hold',
      hold_reason: 'parts',
    });
  });

  test('cancel needs a reason', async () => {
    const requests = woServer('admin');
    renderApp(`/work-orders/${wo().id}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel work order' }));
    const dialog = screen.getByRole('dialog');
    const confirm = within(dialog).getByRole('button', {
      name: 'Cancel work order',
    }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: 'Duplicate' } });
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(requests.find((r) => r.url.endsWith('/transition'))?.body).toMatchObject({
        transition: 'cancel',
        reason: 'Duplicate',
      }),
    );
  });

  test('checklist: a manager adds, reorders and marks steps required', async () => {
    const requests = woServer('manager', {
      checklist: [item('a', 'Isolate', 1), item('b', 'Replace', 2)],
    });
    renderApp(`/work-orders/${wo().id}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Move down: Isolate' }));
    await waitFor(() =>
      expect(requests.find((r) => r.url.endsWith('/checklist/order'))?.body).toEqual({
        item_ids: ['b', 'a'],
      }),
    );
    fireEvent.click(screen.getByRole('checkbox', { name: 'Required: Replace' }));
    await waitFor(() =>
      expect(requests.find((r) => r.method === 'PATCH')?.body).toEqual({ is_required: true }),
    );
    fireEvent.change(screen.getByLabelText('New step'), { target: { value: 'Test run' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add step' }));
    expect(await screen.findByText('Test run')).toBeTruthy();
  });

  test('timeline and notes; a closed work order offers no actions', async () => {
    const events: WoEvent[] = [
      {
        id: 'e1',
        wo_id: wo().id,
        user_id: TOM.id,
        user_name: 'Tom Tech',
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
        occurred_at: STAMP,
      },
    ];
    const requests = woServer('technician', {
      events,
      workOrders: [wo({ status: 'in_progress', assignee_id: ME })],
    });
    renderApp(`/work-orders/${wo().id}`);
    expect(await screen.findByText('Open → In progress')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Note'), { target: { value: 'Seal is cracked' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add note' }));
    await waitFor(() =>
      expect(requests.find((r) => r.url.endsWith('/notes'))?.body).toEqual({
        op_id: expect.any(String),
        body: 'Seal is cracked',
      }),
    );
    cleanup();
    woServer('manager', { workOrders: [wo({ status: 'cancelled' })] });
    renderApp(`/work-orders/${wo().id}`);
    await screen.findByRole('heading', { level: 1, name: 'Replace seal' });
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull();
    expect(screen.queryByLabelText('Note')).toBeNull();
    expect(screen.queryByLabelText('Choose photos')).toBeNull();
    expect(screen.queryByLabelText('Take photo')).toBeNull();
  });

  test('photos: the gallery shows them; the assignee adds one (upload, then attach)', async () => {
    const photo: WoEvent = {
      id: 'e2',
      wo_id: wo().id,
      user_id: TOM.id,
      user_name: 'Tom Tech',
      event_type: 'photo',
      from_status: null,
      to_status: null,
      hold_reason: null,
      body: null,
      file_id: 'f1',
      minutes: null,
      labor_category_id: null,
      checklist_item_id: null,
      result: null,
      value: null,
      occurred_at: STAMP,
    };
    const requests = woServer('technician', {
      events: [photo],
      workOrders: [wo({ status: 'in_progress', assignee_id: ME })],
      extra: (req) => {
        if (req.method === 'PUT' && req.url.startsWith('/api/v1/files/')) return json({}, 201);
        if (req.url.endsWith('/photos')) return json(photo, 201);
        return undefined;
      },
    });
    renderApp(`/work-orders/${wo().id}`);
    const img = await screen.findByRole('img', { name: /^Photo by Tom Tech/ });
    expect(img.getAttribute('src')).toBe('/api/v1/files/f1');
    expect(screen.getByRole('link', { name: /^Photo by Tom Tech/ }).getAttribute('href')).toBe(
      '/api/v1/files/f1',
    );
    expect(screen.getByText('Added a photo')).toBeTruthy();

    const file = new File(['raw'], 'pump.jpg', { type: 'image/jpeg' });
    fireEvent.change(screen.getByLabelText('Choose photos'), { target: { files: [file] } });
    await waitFor(() => expect(requests.some((r) => r.url.endsWith('/photos'))).toBe(true));
    expect(resizePhoto).toHaveBeenCalledWith(file);
    const put = requests.find((r) => r.method === 'PUT');
    expect(put?.body).toBeInstanceOf(Blob);
    const fileId = put?.url.slice('/api/v1/files/'.length);
    expect(requests.find((r) => r.url.endsWith('/photos'))?.body).toEqual({
      op_id: expect.any(String),
      file_id: fileId,
    });

    // An image the browser cannot read is explained, and nothing is sent.
    const sent = requests.length;
    vi.mocked(resizePhoto).mockRejectedValueOnce(new PhotoReadError());
    fireEvent.change(screen.getByLabelText('Choose photos'), { target: { files: [file] } });
    expect(
      await screen.findByText('This image cannot be read. Choose a JPEG or PNG photo.'),
    ).toBeTruthy();
    expect(requests.slice(sent).some((r) => r.method === 'PUT')).toBe(false);
  });

  test('photos: only those who execute the work may add them', async () => {
    woServer('technician', { workOrders: [wo({ status: 'in_progress' })] });
    renderApp(`/work-orders/${wo().id}`);
    expect(await screen.findByText('No photos yet.')).toBeTruthy();
    expect(screen.queryByLabelText('Choose photos')).toBeNull();
    expect(screen.queryByLabelText('Take photo')).toBeNull();
  });
});

describe('execution: checklist results and labor', () => {
  const MECH = {
    id: 'l1',
    category: 'labor_category' as const,
    code: 'MECH',
    label: 'Mechanical',
    sort_order: 1,
    version: 1,
    archived_at: null,
    created_at: STAMP,
    updated_at: STAMP,
  };

  function event(overrides: Partial<WoEvent>): WoEvent {
    return {
      id: 'e',
      wo_id: wo().id,
      user_id: TOM.id,
      user_name: 'Tom Tech',
      event_type: 'note',
      from_status: null,
      to_status: null,
      hold_reason: null,
      body: null,
      file_id: null,
      minutes: null,
      labor_category_id: null,
      checklist_item_id: null,
      result: null,
      value: null,
      occurred_at: STAMP,
      ...overrides,
    };
  }

  function executionServer(role: UserRole, assigneeId: string) {
    return woServer(role, {
      workOrders: [wo({ status: 'in_progress', assignee_id: assigneeId })],
      checklist: [
        { ...item('i1', 'Check the seal', 1), is_required: true },
        {
          ...item('i2', 'Pressure', 2),
          is_required: true,
          result: 'value',
          value: 4.2,
          result_by_name: 'Tom Tech',
          result_at: STAMP,
        },
      ],
      events: [
        event({
          id: 'e1',
          event_type: 'checklist_result',
          checklist_item_id: 'i2',
          result: 'value',
          value: 4.2,
        }),
        event({ id: 'e2', event_type: 'labor', minutes: 45, labor_category_id: MECH.id }),
      ],
      extra: (req) => {
        if (req.url.includes('category=labor_category')) return json({ items: [MECH], total: 1 });
        if (req.url.includes('/result')) return json(item('i1', 'Check the seal', 1));
        if (req.url.endsWith('/labor'))
          return json(event({ event_type: 'labor', minutes: 90 }), 201);
        return undefined;
      },
    });
  }

  test('the assignee records results and a value; progress and timeline', async () => {
    const requests = executionServer('technician', ME);
    renderApp(`/work-orders/${wo().id}`);
    expect(await screen.findByText('Required steps done: 1 of 2')).toBeTruthy();
    expect(await screen.findByText('Pressure: 4.2')).toBeTruthy();
    expect(await screen.findByText(/Logged 45 min/)).toBeTruthy();

    const ok = screen.getByRole('button', { name: 'OK: Check the seal' });
    expect(ok.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(ok);
    await waitFor(() =>
      expect(requests.find((r) => r.url.endsWith('/checklist/i1/result'))?.body).toEqual({
        op_id: expect.any(String),
        result: 'ok',
      }),
    );

    const save = screen.getByRole('button', { name: 'Save value: Check the seal' });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Value: Check the seal'), { target: { value: '3.5' } });
    fireEvent.click(save);
    await waitFor(() =>
      expect(requests.filter((r) => r.url.endsWith('/checklist/i1/result')).at(-1)?.body).toEqual({
        op_id: expect.any(String),
        result: 'value',
        value: 3.5,
      }),
    );
  });

  test('labor: entries with their total; the assignee logs time with a category', async () => {
    const requests = executionServer('technician', ME);
    renderApp(`/work-orders/${wo().id}`);
    expect(await screen.findByText('Total: 45 min')).toBeTruthy();
    const log = screen.getByRole('button', { name: 'Log time' }) as HTMLButtonElement;
    expect(log.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Minutes'), { target: { value: '90' } });
    fireEvent.change(await screen.findByLabelText('Labor category'), {
      target: { value: MECH.id },
    });
    fireEvent.click(log);
    await waitFor(() =>
      expect(requests.find((r) => r.url.endsWith('/labor'))?.body).toEqual({
        op_id: expect.any(String),
        minutes: 90,
        labor_category_id: MECH.id,
      }),
    );
  });

  test('complete: lists what is missing and stays disabled', async () => {
    executionServer('technician', ME);
    renderApp(`/work-orders/${wo().id}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Complete' }));
    const dialog = await screen.findByRole('dialog', { name: 'Complete: WO-000007' });
    expect(within(dialog).getByText('Record a result for: Check the seal')).toBeTruthy();
    expect(within(dialog).getByText('Choose a problem code.')).toBeTruthy();
    expect(within(dialog).queryByText('Log the time worked.')).toBeNull();
    expect(
      (within(dialog).getByRole('button', { name: 'Complete' }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  test('complete: failure codes and a note are sent once nothing is missing', async () => {
    const code = (category: string, id: string, label: string) => ({
      ...MECH,
      category: category as 'labor_category',
      id,
      code: id.toUpperCase(),
      label,
    });
    const requests = woServer('technician', {
      workOrders: [wo({ status: 'in_progress', assignee_id: ME })],
      checklist: [{ ...item('i1', 'Check the seal', 1), is_required: true, result: 'ok' }],
      events: [event({ id: 'e2', event_type: 'labor', minutes: 45 })],
      extra: (req) => {
        for (const [category, id, label] of [
          ['failure_problem', 'p1', 'Leak'],
          ['failure_cause', 'c1', 'Wear'],
          ['failure_remedy', 'r1', 'Replaced'],
        ] as const) {
          if (req.url.includes(`category=${category}&`)) {
            return json({ items: [code(category, id, label)], total: 1 });
          }
        }
        if (req.url.endsWith('/transition')) return json(wo({ status: 'completed' }));
        return undefined;
      },
    });
    renderApp(`/work-orders/${wo().id}`);
    expect(await screen.findByText('Problem')).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'Complete' }));
    const dialog = await screen.findByRole('dialog', { name: 'Complete: WO-000007' });
    const confirm = within(dialog).getByRole('button', { name: 'Complete' }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    for (const [label, id] of [
      ['Problem', 'p1'],
      ['Cause', 'c1'],
      ['Remedy', 'r1'],
    ] as const) {
      const select = await within(dialog).findByLabelText(label);
      await waitFor(() => expect(within(select).getAllByRole('option')).toHaveLength(2));
      fireEvent.change(select, { target: { value: id } });
    }
    fireEvent.change(within(dialog).getByLabelText('Completion note (optional)'), {
      target: { value: 'Seal replaced' },
    });
    expect(confirm.disabled).toBe(false);
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(requests.find((r) => r.url.endsWith('/transition'))?.body).toEqual({
        op_id: expect.any(String),
        transition: 'complete',
        failure_problem_id: 'p1',
        failure_cause_id: 'c1',
        failure_remedy_id: 'r1',
        reason: 'Seal replaced',
      }),
    );
  });

  test('preventive work shows the fixed failure code PM', async () => {
    woServer('manager', { workOrders: [wo({ kind: 'preventive' })] });
    renderApp(`/work-orders/${wo().id}`);
    expect(await screen.findByText('PM')).toBeTruthy();
    expect(screen.queryByText('Problem')).toBeNull();
  });

  test('those who do not execute the work see results and labor, without controls', async () => {
    executionServer('technician', TOM.id);
    renderApp(`/work-orders/${wo().id}`);
    expect(await screen.findByText('Total: 45 min')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'OK: Check the seal' })).toBeNull();
    expect(screen.queryByLabelText('Minutes')).toBeNull();
  });
});

describe('close-out: verify and follow-ups', () => {
  const MIA = { id: '019a8c7e-0000-7000-8000-0000000000f2', name: 'Mia Manager' };

  function change(id: string, from: WoEvent['from_status'], to: WoEvent['to_status'], who = TOM) {
    return {
      id,
      wo_id: wo().id,
      user_id: who.id,
      user_name: who.name,
      event_type: 'status_change' as const,
      from_status: from,
      to_status: to,
      hold_reason: null,
      body: null,
      file_id: null,
      minutes: null,
      labor_category_id: null,
      checklist_item_id: null,
      result: null,
      value: null,
      occurred_at: STAMP,
    };
  }

  test('verify asks first, naming the completer; the summary shows who completed it', async () => {
    const requests = woServer('manager', {
      workOrders: [wo({ status: 'completed' })],
      events: [change('e1', 'in_progress', 'completed')],
      extra: (req) =>
        req.url.endsWith('/transition') ? json(wo({ status: 'verified' })) : undefined,
    });
    renderApp(`/work-orders/${wo().id}`);
    expect(await screen.findByText(/^Completed by Tom Tech/)).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'Verify' }));
    const dialog = await screen.findByRole('dialog', { name: 'Verify: WO-000007' });
    expect(
      within(dialog).getByText('Completed by Tom Tech. Verifying closes the work order for good.'),
    ).toBeTruthy();
    expect(requests.some((r) => r.url.endsWith('/transition'))).toBe(false);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Verify' }));
    await waitFor(() =>
      expect(requests.find((r) => r.url.endsWith('/transition'))?.body).toEqual({
        op_id: expect.any(String),
        transition: 'verify',
      }),
    );
  });

  test('a verified WO offers a follow-up, prefilled and linked to it', async () => {
    const created = wo({ id: 'w-follow', number: 9, title: 'Follow-up: Replace seal' });
    const requests = woServer('manager', {
      workOrders: [
        wo({ status: 'verified' }),
        wo({
          id: 'w-old',
          number: 8,
          title: 'Earlier follow-up',
          parent_wo_id: wo().id,
          parent_number: 7,
        }),
      ],
      events: [
        change('e1', 'in_progress', 'completed'),
        change('e2', 'completed', 'verified', MIA),
      ],
      extra: (req) =>
        req.method === 'POST' && req.url === '/api/v1/work-orders' ? json(created, 201) : undefined,
    });
    renderApp(`/work-orders/${wo().id}`);
    expect(await screen.findByText(/Verified by Mia Manager/)).toBeTruthy();
    // Its existing follow-up is listed.
    expect(await screen.findByRole('link', { name: 'WO-000008' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Create follow-up' }));
    const dialog = await screen.findByRole('dialog', { name: 'Follow-up of WO-000007' });
    expect((within(dialog).getByLabelText('Title') as HTMLInputElement).value).toBe(
      'Follow-up: Replace seal',
    );
    expect(within(dialog).queryByLabelText('Site')).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(
        requests.find((r) => r.method === 'POST' && r.url === '/api/v1/work-orders')?.body,
      ).toMatchObject({
        site_id: SITE_A.id,
        title: 'Follow-up: Replace seal',
        parent_wo_id: wo().id,
      }),
    );
  });

  test('a follow-up links back to its parent; open work offers no follow-up', async () => {
    woServer('manager', {
      workOrders: [wo({ id: 'w-child', number: 9, parent_wo_id: 'w-parent', parent_number: 3 })],
    });
    renderApp('/work-orders/w-child');
    const link = await screen.findByRole('link', { name: 'WO-000003' });
    expect(link.getAttribute('href')).toBe('/work-orders/w-parent');
    expect(screen.queryByRole('button', { name: 'Create follow-up' })).toBeNull();
  });
});

describe('parts on a work order (M7)', () => {
  const WO_ID = wo().id;
  const PART = '019a8c7e-0000-7000-8000-0000000000p1';

  function moved(overrides: Partial<StockMovement> = {}): StockMovement {
    return {
      id: crypto.randomUUID(),
      part_id: PART,
      part_code: 'BRG-6204',
      part_name: 'Bearing 6204',
      unit_code: 'PCS',
      site_id: SITE_A.id,
      site_code: SITE_A.code,
      movement_type: 'consume',
      quantity: -2,
      reason: null,
      wo_id: WO_ID,
      wo_number: 7,
      user_id: TOM.id,
      user_name: TOM.name,
      occurred_at: STAMP,
      created_at: STAMP,
      ...overrides,
    };
  }

  /** Answers the panel's reads; `post` answers its writes. */
  function partsExtra(
    movements: StockMovement[],
    post: (req: FakeRequest) => Response = () => json({}, 201),
  ) {
    return (req: FakeRequest) => {
      const { url, method } = req;
      if (url === `/api/v1/work-orders/${WO_ID}/parts`) {
        return method === 'GET' ? json({ items: movements, total: movements.length }) : post(req);
      }
      if (url === '/api/v1/assets/a1/parts') {
        return json({
          items: [
            {
              part_id: PART,
              code: 'BRG-6204',
              name: 'Bearing 6204',
              unit_code: 'PCS',
              unit_label: 'Pieces',
              archived_at: null,
              stock: { site_id: SITE_A.id, on_hand: 5 },
            },
          ],
          total: 1,
        });
      }
      if (url.startsWith('/api/v1/parts?')) {
        return json({
          items: [
            {
              id: 'seal',
              code: 'SEAL-1',
              name: 'Shaft seal',
              unit_code: 'PCS',
              stock: [{ site_id: 'elsewhere', on_hand: 9 }],
            },
          ],
          total: 1,
        });
      }
      return undefined;
    };
  }

  test('net use per part and each entry; only those who execute change it', async () => {
    woServer('manager', {
      extra: partsExtra([
        moved(),
        moved({ movement_type: 'return', quantity: 0.5 }),
        moved({ part_id: 'p2', part_code: 'SEAL-1', part_name: 'Shaft seal', quantity: -1 }),
      ]),
    });
    renderApp(`/work-orders/${WO_ID}`);
    const panel = (await screen.findByRole('heading', { name: 'Parts' })).closest(
      'section',
    ) as HTMLElement;
    expect(await within(panel).findByText('1.5 PCS used')).toBeTruthy();
    expect(within(panel).getByText('1 PCS used')).toBeTruthy();
    expect(within(panel).getByText(/Returned 0.5 PCS of BRG-6204/)).toBeTruthy();
    expect(within(panel).getByRole('button', { name: 'Use part' })).toBeTruthy();
    expect(within(panel).getByRole('button', { name: 'Return BRG-6204' })).toBeTruthy();
    cleanup();

    // A technician who is not the assignee only reads.
    woServer('technician', { extra: partsExtra([moved()]) });
    renderApp(`/work-orders/${WO_ID}`);
    expect(await screen.findByText('2 PCS used')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Use part' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Return BRG-6204' })).toBeNull();
  });

  test('nothing used yet says so', async () => {
    woServer('manager');
    renderApp(`/work-orders/${WO_ID}`);
    expect(await screen.findByText('No parts used yet.')).toBeTruthy();
  });

  test('use a part: the asset’s parts first, or search; too little stock is explained', async () => {
    let refuse = true;
    const requests = woServer('manager', {
      workOrders: [wo({ asset_id: 'a1', asset_code: 'P-101', asset_name: 'Feed pump' })],
      extra: partsExtra([], () => {
        if (refuse) {
          refuse = false;
          return json(
            { error: { code: 'INSUFFICIENT_STOCK', message: 'x', details: { on_hand: 1 } } },
            409,
          );
        }
        return json({}, 201);
      }),
    });
    renderApp(`/work-orders/${WO_ID}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Use part' }));
    const dialog = await screen.findByRole('dialog', { name: 'Use a part' });
    expect(within(dialog).getByText('Parts for this asset')).toBeTruthy();
    expect(await within(dialog).findByText('5 PCS on hand')).toBeTruthy();

    // A search shows the stock of the WO's site only.
    fireEvent.change(within(dialog).getByLabelText('Search'), { target: { value: 'seal' } });
    expect(await within(dialog).findByText('SEAL-1 — Shaft seal')).toBeTruthy();
    expect(within(dialog).getByText('Not stocked')).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText('Search'), { target: { value: '' } });

    fireEvent.click(await within(dialog).findByRole('button', { name: 'Choose BRG-6204' }));
    fireEvent.change(within(dialog).getByLabelText('Quantity (PCS)'), { target: { value: '2' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Use' }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe(
      'Not enough stock: 1 on hand.',
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Use' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const posts = requests.filter((r) => r.method === 'POST');
    expect(posts).toHaveLength(2);
    expect(posts[0]?.url).toBe(`/api/v1/work-orders/${WO_ID}/parts`);
    expect(posts[0]?.body).toEqual({
      op_id: expect.any(String),
      part_id: PART,
      movement_type: 'consume',
      quantity: 2,
    });
    const [first, second] = posts.map((r) => (r.body as { op_id: string }).op_id);
    expect(second).toBe(first);
  });

  test('return some of what was used', async () => {
    const requests = woServer('manager', { extra: partsExtra([moved()]) });
    renderApp(`/work-orders/${WO_ID}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Return BRG-6204' }));
    const dialog = await screen.findByRole('dialog', { name: 'Return BRG-6204 to stock' });
    expect(within(dialog).getByText('This work order used 2 PCS.')).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText('Quantity (PCS)'), { target: { value: '1' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Return' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(requests.find((r) => r.method === 'POST')?.body).toEqual({
      op_id: expect.any(String),
      part_id: PART,
      movement_type: 'return',
      quantity: 1,
    });
  });
});

describe('my work', () => {
  test('my unfinished work, each linked to its execute screen', async () => {
    const requests = woServer('technician', { workOrders: [wo()] });
    renderApp('/my-work');
    expect(await screen.findByRole('heading', { name: 'My work' })).toBeTruthy();
    const link = await screen.findByRole('link', { name: /Replace seal/ });
    expect(link.getAttribute('href')).toBe(`/my-work/${wo().id}`);
    expect(
      requests.some((r) => r.url.includes('assignee_id=me&status=open,in_progress,on_hold')),
    ).toBe(true);
  });
});
