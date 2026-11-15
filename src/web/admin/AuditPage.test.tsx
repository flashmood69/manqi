// @vitest-environment jsdom
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { AuditEventItem } from '../../shared/schemas/audit.ts';
import { apiError, fakeServer, json, renderApp } from '../testing.tsx';
import { describeDetails } from './AuditPage.tsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const SITE_A = { id: '019a8c7e-0000-7000-8000-00000000000a', code: 'ALPHA', name: 'Alpha' };
const ADA = '019a8c7e-0000-7000-8000-0000000000a1';
const SITE_RECORD = '019a8c7e-0000-7000-8000-0000000000ff';

function event(overrides: Partial<AuditEventItem> = {}): AuditEventItem {
  return {
    id: crypto.randomUUID(),
    occurred_at: '2026-11-15T09:04:00.000Z',
    actor_type: 'user',
    actor_id: ADA,
    actor_name: 'Ada Admin',
    action: 'site.update',
    entity_type: 'site',
    entity_id: SITE_RECORD,
    site_id: SITE_A.id,
    site_code: 'ALPHA',
    details: { changes: { name: { from: 'Alpha', to: 'Alpha plant' } } },
    ...overrides,
  };
}

/** Answers /audit-events with `pages` (one per offset step) and /sites with SITE_A. */
function auditServer(all: AuditEventItem[], pageSize = 50) {
  return fakeServer('admin', (req) => {
    if (req.url.startsWith('/api/v1/sites?')) return json({ items: [SITE_A], total: 1 });
    if (req.url.startsWith('/api/v1/audit-events?')) {
      const params = new URL(req.url, 'http://x').searchParams;
      const offset = Number(params.get('offset'));
      const filtered = all.filter(
        (e) =>
          (!params.get('action') || e.action === params.get('action')) &&
          (!params.get('actor_id') || e.actor_id === params.get('actor_id')) &&
          (!params.get('entity_id') || e.entity_id === params.get('entity_id')),
      );
      return json({ items: filtered.slice(offset, offset + pageSize), total: filtered.length });
    }
    return undefined;
  });
}

function lastAuditUrl(requests: Array<{ url: string }>): URLSearchParams {
  const url = requests.filter((r) => r.url.startsWith('/api/v1/audit-events?')).at(-1)?.url ?? '';
  return new URL(url, 'http://x').searchParams;
}

describe('describeDetails', () => {
  test('changes as "field: from → to", other details as "key: value"', () => {
    expect(
      describeDetails({
        changes: { name: { from: 'A', to: 'B' }, site_ids: { from: [], to: ['x'] } },
      }),
    ).toEqual(['name: A → B', 'site_ids: [] → ["x"]']);
    expect(describeDetails({ role: 'admin', via: 'cli', note: null })).toEqual([
      'role: admin',
      'via: cli',
      'note: —',
    ]);
    expect(describeDetails({})).toEqual([]);
  });
});

describe('Admin › Audit log', () => {
  test('shows events with time, person, action, record, site and changes', async () => {
    auditServer([
      event(),
      event({
        actor_type: 'system',
        actor_id: null,
        actor_name: null,
        action: 'job.run',
        entity_type: 'job',
        entity_id: null,
        site_id: null,
        site_code: null,
        details: {},
      }),
    ]);
    renderApp('/admin/audit');
    const row = (await screen.findByText('Ada Admin')).closest('tr') as HTMLElement;
    expect(within(row).getByText('site.update')).toBeTruthy();
    expect(within(row).getByText('ALPHA')).toBeTruthy();
    expect(within(row).getByText('name: Alpha → Alpha plant')).toBeTruthy();
    expect(within(row).getByText(`site ${SITE_RECORD.slice(-8)}`)).toBeTruthy();
    expect(row.querySelector('time')?.getAttribute('dateTime')).toBe('2026-11-15T09:04:00.000Z');
    expect(screen.getByText('System')).toBeTruthy();
    expect(screen.getByText(/2 events/)).toBeTruthy();
  });

  test('clicking a person or a record filters to them; the chip clears it', async () => {
    const requests = auditServer([
      event(),
      event({
        actor_id: crypto.randomUUID(),
        actor_name: 'Bo Other',
        entity_id: crypto.randomUUID(),
      }),
    ]);
    renderApp('/admin/audit');
    fireEvent.click(await screen.findByRole('button', { name: 'Ada Admin' }));
    await vi.waitFor(() => expect(screen.queryByText('Bo Other')).toBeNull());
    expect(lastAuditUrl(requests).get('actor_id')).toBe(ADA);

    fireEvent.click(screen.getByRole('button', { name: `site ${SITE_RECORD.slice(-8)}` }));
    await vi.waitFor(() => expect(lastAuditUrl(requests).get('entity_id')).toBe(SITE_RECORD));
    expect(lastAuditUrl(requests).get('entity_type')).toBe('site');

    fireEvent.click(screen.getByRole('button', { name: /Clear filter: Person: Ada Admin/ }));
    await vi.waitFor(() => expect(lastAuditUrl(requests).get('actor_id')).toBeNull());
  });

  test('action, site and dates become API filters; the "to" day is included', async () => {
    const requests = auditServer([event()]);
    renderApp('/admin/audit');
    await screen.findByText('Ada Admin');
    fireEvent.change(screen.getByLabelText('Action'), { target: { value: 'site.update' } });
    fireEvent.change(await screen.findByLabelText('Site'), { target: { value: SITE_A.id } });
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-11-01' } });
    fireEvent.change(screen.getByLabelText('To (inclusive)'), { target: { value: '2026-11-15' } });
    await vi.waitFor(() => expect(lastAuditUrl(requests).get('to')).not.toBeNull());
    const params = lastAuditUrl(requests);
    expect(params.get('action')).toBe('site.update');
    expect(params.get('site_id')).toBe(SITE_A.id);
    expect(params.get('from')).toBe(new Date('2026-11-01T00:00:00').toISOString());
    expect(params.get('to')).toBe(new Date('2026-11-16T00:00:00').toISOString());
  });

  test('the export link carries the same filters', async () => {
    auditServer([event()]);
    renderApp('/admin/audit');
    fireEvent.change(await screen.findByLabelText('Action'), { target: { value: 'site.update' } });
    const link = screen.getByRole('link', { name: 'Export CSV' });
    const href = new URL(link.getAttribute('href') ?? '', 'http://x');
    expect(href.pathname).toBe('/api/v1/audit-events');
    expect(href.searchParams.get('format')).toBe('csv');
    expect(href.searchParams.get('action')).toBe('site.update');
  });

  test('"Load more" fetches the next page', async () => {
    const many = Array.from({ length: 3 }, (_, i) => event({ actor_name: `Person ${i}` }));
    auditServer(many, 2);
    renderApp('/admin/audit');
    await screen.findByText('Person 1');
    expect(screen.queryByText('Person 2')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    expect(await screen.findByText('Person 2')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  });

  test('empty, load error, and not allowed for technicians', async () => {
    auditServer([]);
    renderApp('/admin/audit');
    expect(await screen.findByText('No events match.')).toBeTruthy();
    cleanup();

    fakeServer('admin', (req) =>
      req.url.startsWith('/api/v1/audit')
        ? apiError(500, 'INTERNAL_ERROR')
        : json({ items: [], total: 0 }),
    );
    renderApp('/admin/audit');
    expect((await screen.findByRole('alert')).textContent).toContain('could not be loaded');
    cleanup();

    const requests = fakeServer('technician');
    renderApp('/admin/audit');
    expect(await screen.findByText('You do not have access to this page.')).toBeTruthy();
    expect(requests.some((r) => r.url.startsWith('/api/v1/audit'))).toBe(false);
  });

  test('managers reach it from the Admin hub', async () => {
    fakeServer('manager', () => json({ items: [], total: 0 }));
    const router = renderApp('/admin');
    fireEvent.click(await screen.findByRole('link', { name: /Audit log/ }));
    expect(router.state.location.pathname).toBe('/admin/audit');
  });
});
