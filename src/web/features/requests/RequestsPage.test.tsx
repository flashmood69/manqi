// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { UserRole } from '../../../shared/domain/permissions.ts';
import type { Lookup } from '../../../shared/schemas/lookups.ts';
import type { WorkRequest } from '../../../shared/schemas/requests.ts';
import { apiError, type FakeRequest, fakeServer, json, renderApp } from '../../testing.tsx';
import { SITE_A } from '../assets/fake.ts';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const STAMP = '2026-11-15T09:00:00.000Z';
const PUMP_ID = '019a8c7e-0000-7000-8000-0000000000b1';

function category(id: string, label: string, archived = false): Lookup {
  return {
    id,
    category: 'work_category',
    code: label.toUpperCase(),
    label,
    sort_order: 0,
    version: 1,
    archived_at: archived ? STAMP : null,
    created_at: STAMP,
    updated_at: STAMP,
  };
}
const PLUMBING = category('019a8c7e-0000-7000-8000-0000000000c1', 'Plumbing');
const ELECTRICAL = category('019a8c7e-0000-7000-8000-0000000000c2', 'Electrical');
const OLD = category('019a8c7e-0000-7000-8000-0000000000c3', 'Old category', true);

function request(overrides: Partial<WorkRequest> = {}): WorkRequest {
  return {
    id: '019a8c7e-0000-7000-8000-0000000000d1',
    number: 42,
    site_id: SITE_A.id,
    asset_id: PUMP_ID,
    asset_code: 'P-101',
    asset_name: 'Feed pump',
    category_id: PLUMBING.id,
    description: 'Pump leaking\nat the shaft',
    source: 'app',
    requested_by: '019a8c7e-0000-7000-8000-0000000000e1',
    requester_name: 'Rita Requester',
    reporter_contact: null,
    status: 'new',
    decided_by: null,
    decided_at: null,
    reject_reason: null,
    work_order_id: null,
    work_order_number: null,
    version: 1,
    created_at: STAMP,
    updated_at: STAMP,
    ...overrides,
  };
}

/** A fake API with one site, three categories and the given requests (changed in place). */
function requestServer(
  role: UserRole,
  requests: WorkRequest[],
  extra: (req: FakeRequest) => Response | undefined = () => undefined,
) {
  return fakeServer(
    role,
    (req) => {
      const answer = extra(req);
      if (answer) return answer;
      const { url, method } = req;
      if (url.startsWith('/api/v1/sites')) return json({ items: [SITE_A], total: 1 });
      if (url.startsWith('/api/v1/lookups')) {
        return json({ items: [PLUMBING, ELECTRICAL, OLD], total: 3 });
      }
      if (url.startsWith('/api/v1/assets?')) {
        return json({
          items: [{ id: PUMP_ID, site_id: SITE_A.id, code: 'P-101', name: 'Feed pump' }],
          total: 1,
        });
      }
      if (url.startsWith('/api/v1/work-requests/defaults')) {
        return json({ category_id: ELECTRICAL.id });
      }
      if (url.startsWith('/api/v1/work-requests?')) {
        const status = new URL(url, 'http://x').searchParams.get('status');
        const items = requests.filter((r) => !status || r.status === status);
        return json({ items, total: items.length });
      }
      const match = url.match(/^\/api\/v1\/work-requests\/([^/]+)(\/\w+)?$/);
      const found = requests.find((r) => r.id === match?.[1]);
      if (found && method === 'GET') return json(found);
      if (found && method === 'PATCH') {
        Object.assign(found, req.body, { version: found.version + 1 });
        return json(found);
      }
      if (found && match?.[2] === '/convert') {
        Object.assign(found, { status: 'converted', work_order_number: 7, version: 2 });
        return json({ request: found, work_order: { id: 'wo', number: 7 } }, 201);
      }
      if (found && match?.[2] === '/reject') {
        const { reason } = req.body as { reason: string };
        Object.assign(found, { status: 'rejected', reject_reason: reason, version: 2 });
        return json(found);
      }
      return undefined;
    },
    { siteIds: [SITE_A.id] },
  );
}

describe('reporting a problem', () => {
  test('pick an asset: its category is preselected; the report is sent with an op_id', async () => {
    const requests = requestServer('requester', [], (req) =>
      req.method === 'POST' && req.url === '/api/v1/work-requests'
        ? json(request({ number: 43 }), 201)
        : undefined,
    );
    renderApp('/requests/new');
    expect(await screen.findByRole('heading', { name: 'Report a problem' })).toBeTruthy();
    // One site: no site to choose.
    expect(screen.queryByLabelText('Site')).toBeNull();
    const send = screen.getByRole('button', { name: 'Send report' }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);

    fireEvent.change(await screen.findByLabelText('Search assets'), { target: { value: 'pu' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Choose P-101 · Feed pump' }));
    const select = screen.getByLabelText('Category') as HTMLSelectElement;
    await waitFor(() => expect(select.value).toBe(ELECTRICAL.id));
    // Archived categories are not offered.
    expect(within(select).queryByText('Old category')).toBeNull();
    fireEvent.change(screen.getByLabelText('What is the problem?'), {
      target: { value: 'Water on the floor' },
    });
    fireEvent.click(send);

    expect(await screen.findByRole('heading', { name: 'Report sent' })).toBeTruthy();
    expect(screen.getByText(/Your reference is RQ-000043/)).toBeTruthy();
    const post = requests.find((r) => r.method === 'POST');
    expect(post?.body).toEqual({
      op_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      site_id: SITE_A.id,
      asset_id: PUMP_ID,
      category_id: ELECTRICAL.id,
      description: 'Water on the floor',
    });
    expect(screen.getByRole('link', { name: 'See my requests' }).getAttribute('href')).toBe(
      '/requests',
    );
  });

  test('a category chosen by hand is kept; a failed send keeps the form and its op_id', async () => {
    let attempts = 0;
    const requests = requestServer('technician', [], (req) => {
      if (req.method !== 'POST') return undefined;
      attempts += 1;
      return attempts === 1 ? apiError(500, 'INTERNAL_ERROR') : json(request(), 201);
    });
    renderApp('/requests/new');
    const select = (await screen.findByLabelText('Category')) as HTMLSelectElement;
    await waitFor(() => expect(within(select).getByText('Plumbing')).toBeTruthy());
    fireEvent.change(select, { target: { value: PLUMBING.id } });
    fireEvent.change(screen.getByLabelText('Search assets'), { target: { value: 'pu' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Choose P-101 · Feed pump' }));
    fireEvent.change(screen.getByLabelText('What is the problem?'), { target: { value: 'Noise' } });
    await screen.findByRole('button', { name: 'Remove' });
    expect(select.value).toBe(PLUMBING.id);

    fireEvent.click(screen.getByRole('button', { name: 'Send report' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Send report' }));
    expect(await screen.findByRole('heading', { name: 'Report sent' })).toBeTruthy();
    const opIds = requests
      .filter((r) => r.method === 'POST')
      .map((r) => (r.body as { op_id: string }).op_id);
    expect(opIds).toHaveLength(2);
    expect(opIds[0]).toBe(opIds[1]);
  });

  test('from an asset page: the asset is preselected', async () => {
    requestServer('technician', [], (req) =>
      req.url === `/api/v1/assets/${PUMP_ID}`
        ? json({ id: PUMP_ID, site_id: SITE_A.id, code: 'P-101', name: 'Feed pump' })
        : undefined,
    );
    renderApp(`/requests/new?asset=${PUMP_ID}`);
    expect(await screen.findByText('P-101')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Remove' })).toBeTruthy();
    expect(screen.queryByLabelText('Search assets')).toBeNull();
  });
});

describe('request lists', () => {
  test('requesters see "My requests" without the reporter column', async () => {
    requestServer('requester', [request(), request({ id: 'r2', number: 44, status: 'rejected' })]);
    renderApp('/requests');
    expect(await screen.findByRole('heading', { name: 'My requests' })).toBeTruthy();
    expect(await screen.findByRole('link', { name: 'RQ-000042' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'RQ-000044' })).toBeTruthy();
    expect(screen.queryByRole('columnheader', { name: 'Reported by' })).toBeNull();
    // Requesters cannot export (PRD §13, B-74).
    expect(screen.queryByRole('link', { name: 'Export CSV' })).toBeNull();
  });

  test('managers start on the queue of new requests and can switch to all', async () => {
    const requests = requestServer('manager', [
      request(),
      request({ id: 'r2', number: 44, status: 'converted' }),
    ]);
    renderApp('/requests');
    expect(await screen.findByRole('heading', { name: 'Requests' })).toBeTruthy();
    expect(await screen.findByRole('link', { name: 'RQ-000042' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'RQ-000044' })).toBeNull();
    expect(screen.getByRole('cell', { name: 'Rita Requester' })).toBeTruthy();
    expect(screen.getByRole('cell', { name: 'Plumbing' })).toBeTruthy();
    expect(requests.some((r) => r.url.includes('status=new'))).toBe(true);

    fireEvent.mouseDown(screen.getByRole('tab', { name: 'All' }));
    expect(await screen.findByRole('link', { name: 'RQ-000044' })).toBeTruthy();
  });

  test('reviewers open on "Routed to me" and can switch to all requests of their sites', async () => {
    const requests = requestServer('manager', [request()]);
    renderApp('/requests');
    await screen.findByRole('link', { name: 'RQ-000042' });
    const routed = screen.getByRole('tab', { name: 'Routed to me' });
    expect(routed.getAttribute('aria-selected')).toBe('true');
    expect(requests.some((r) => r.url.includes('routed=me'))).toBe(true);

    fireEvent.mouseDown(screen.getByRole('tab', { name: 'All requests of my sites' }));
    await waitFor(() =>
      expect(
        requests.some(
          (r) => r.url.startsWith('/api/v1/work-requests?') && !r.url.includes('routed='),
        ),
      ).toBe(true),
    );
  });

  test('technicians have no review queue switch', async () => {
    const requests = requestServer('technician', [request()]);
    renderApp('/requests');
    await screen.findByRole('link', { name: 'RQ-000042' });
    expect(screen.queryByRole('tab', { name: 'Routed to me' })).toBeNull();
    expect(requests.some((r) => r.url.includes('routed='))).toBe(false);
    // Staff export the list they see.
    expect(screen.getByRole('link', { name: 'Export CSV' }).getAttribute('href')).toBe(
      '/api/v1/work-requests?format=csv',
    );
  });
});

describe('reviewing a request', () => {
  test('convert: the title is prefilled from the description', async () => {
    const requests = requestServer('manager', [request()]);
    renderApp(`/requests/${request().id}`);
    expect(await screen.findByRole('heading', { level: 1, name: 'RQ-000042' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Convert to work order' }));
    const dialog = screen.getByRole('dialog', { name: 'Convert RQ-000042 to a work order' });
    expect((within(dialog).getByLabelText('Work order title') as HTMLInputElement).value).toBe(
      'Pump leaking',
    );
    fireEvent.change(within(dialog).getByLabelText('Priority'), { target: { value: 'high' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Convert to work order' }));

    expect(await screen.findByText('WO-000007')).toBeTruthy();
    expect(screen.getAllByText('Accepted').length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Reject' })).toBeNull();
    expect(requests.find((r) => r.url.endsWith('/convert'))?.body).toEqual({
      op_id: expect.any(String),
      title: 'Pump leaking',
      priority: 'high',
    });
  });

  test('reject needs a reason, which is then shown', async () => {
    const requests = requestServer('admin', [request()]);
    renderApp(`/requests/${request().id}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Reject' }));
    const dialog = screen.getByRole('dialog', { name: 'Reject RQ-000042' });
    const confirm = within(dialog).getByRole('button', { name: 'Reject' }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText('Reason'), {
      target: { value: 'Not maintenance' },
    });
    fireEvent.click(confirm);
    expect(await screen.findByText('Not maintenance')).toBeTruthy();
    expect(requests.find((r) => r.url.endsWith('/reject'))?.body).toEqual({
      reason: 'Not maintenance',
    });
  });

  test('change the category', async () => {
    const requests = requestServer('manager', [request()]);
    renderApp(`/requests/${request().id}`);
    const select = (await screen.findByLabelText('Category')) as HTMLSelectElement;
    await waitFor(() => expect(select.value).toBe(PLUMBING.id));
    const save = screen.getByRole('button', { name: 'Save category' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(select, { target: { value: ELECTRICAL.id } });
    fireEvent.click(save);
    await waitFor(() =>
      expect(requests.find((r) => r.method === 'PATCH')?.body).toEqual({
        version: 1,
        category_id: ELECTRICAL.id,
      }),
    );
  });

  test('a request decided meanwhile: the error is explained', async () => {
    requestServer('manager', [request()], (req) =>
      req.url.endsWith('/reject') ? apiError(409, 'REQUEST_DECIDED') : undefined,
    );
    renderApp(`/requests/${request().id}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Reject' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: 'x' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reject' }));
    expect(await within(dialog).findByText(/already accepted or rejected/)).toBeTruthy();
  });

  test('technicians and requesters only read; unknown requests are not found', async () => {
    requestServer('technician', [request()]);
    renderApp(`/requests/${request().id}`);
    expect(await screen.findByRole('heading', { level: 1, name: 'RQ-000042' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Reject' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save category' })).toBeNull();
    cleanup();
    requestServer('requester', []);
    renderApp('/requests/019a8c7e-0000-7000-8000-0000000000ff');
    expect(await screen.findByRole('heading', { name: 'Request not found' })).toBeTruthy();
  });
});
