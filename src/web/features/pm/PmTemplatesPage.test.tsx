// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { UserRole } from '../../../shared/domain/permissions.ts';
import type { PmTemplate } from '../../../shared/schemas/pm.ts';
import { apiError, type FakeRequest, fakeServer, json, renderApp } from '../../testing.tsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const STAMP = '2026-11-16T09:00:00.000Z';

function template(overrides: Partial<PmTemplate> = {}): PmTemplate {
  return {
    id: crypto.randomUUID(),
    name: 'Monthly pump check',
    description: 'Lock out first.',
    checklist: [
      { label: 'Check the seal', is_required: true },
      { label: 'Grease the bearing', is_required: false },
    ],
    estimated_minutes: 45,
    version: 1,
    archived_at: null,
    created_at: STAMP,
    updated_at: STAMP,
    ...overrides,
  };
}

function templatesServer(
  role: UserRole,
  initial: PmTemplate[],
  onWrite?: (req: FakeRequest) => Response | undefined,
) {
  let items = [...initial];
  return fakeServer(role, (req) => {
    if (req.method === 'GET' && req.url.startsWith('/api/v1/pm-templates?')) {
      const params = new URL(req.url, 'http://x').searchParams;
      const list = items.filter((p) => params.get('include_archived') === 'true' || !p.archived_at);
      return json({ items: list, total: list.length });
    }
    const custom = onWrite?.(req);
    if (custom) return custom;
    if (req.method === 'POST' && req.url === '/api/v1/pm-templates') {
      const created = template(req.body as Partial<PmTemplate>);
      items = [...items, created];
      return json(created, 201);
    }
    if (req.method === 'PATCH') {
      const id = req.url.split('/').pop();
      items = items.map((p) =>
        p.id === id ? { ...p, ...(req.body as object), version: p.version + 1 } : p,
      );
      return json(items.find((p) => p.id === id));
    }
    const archive = req.url.match(/^\/api\/v1\/pm-templates\/(.+)\/(archive|restore)$/);
    if (req.method === 'POST' && archive) {
      items = items.map((p) =>
        p.id === archive[1] ? { ...p, archived_at: archive[2] === 'archive' ? STAMP : null } : p,
      );
      return json(items.find((p) => p.id === archive[1]));
    }
    return undefined;
  });
}

function change(container: HTMLElement, label: string, value: string) {
  fireEvent.change(within(container).getByLabelText(label), { target: { value } });
}

describe('Preventive maintenance › Templates', () => {
  test('lists templates with step count and estimated minutes', async () => {
    templatesServer('manager', [
      template(),
      template({ name: 'Annual fan check', checklist: [], estimated_minutes: null }),
    ]);
    renderApp('/pm/templates');
    const row = (await screen.findByText('Monthly pump check')).closest('tr') as HTMLElement;
    expect(within(row).getByText('2')).toBeTruthy();
    expect(within(row).getByText('45 min')).toBeTruthy();
    const fan = screen.getByText('Annual fan check').closest('tr') as HTMLElement;
    expect(within(fan).getByText('0')).toBeTruthy();
    expect(within(fan).getByText('—')).toBeTruthy();
  });

  test('creates a template with ordered, required and optional steps', async () => {
    const requests = templatesServer('admin', []);
    renderApp('/pm/templates');
    fireEvent.click(await screen.findByRole('button', { name: 'Add template' }));
    const dialog = screen.getByRole('dialog');
    change(dialog, 'Name', 'Weekly compressor check');
    change(dialog, 'Description', 'Drain the condensate.');
    change(dialog, 'Estimated minutes', '30');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add step' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add step' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add step' }));
    const steps = within(dialog).getAllByRole('group', { name: /^Step \d+$/ });
    change(steps[0] as HTMLElement, 'Step', 'Check the oil level');
    fireEvent.click(within(steps[0] as HTMLElement).getByLabelText('Required to complete'));
    change(steps[1] as HTMLElement, 'Step', 'Drain the tank');
    change(steps[2] as HTMLElement, 'Step', 'Remove me');
    // Move "Drain the tank" first, then remove the third step.
    fireEvent.click(within(steps[1] as HTMLElement).getByRole('button', { name: 'Move up' }));
    const reordered = within(dialog).getAllByRole('group', { name: /^Step \d+$/ });
    fireEvent.click(within(reordered[2] as HTMLElement).getByRole('button', { name: 'Remove' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const post = requests.find((r) => r.method === 'POST');
    expect(post?.body).toMatchObject({
      name: 'Weekly compressor check',
      description: 'Drain the condensate.',
      estimated_minutes: 30,
      checklist: [
        { label: 'Drain the tank', is_required: false },
        { label: 'Check the oil level', is_required: true },
      ],
    });
    expect((post?.body as { op_id?: string } | undefined)?.op_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(await screen.findByText('Weekly compressor check')).toBeTruthy();
  });

  test('edits with the current version; an empty minutes field clears them', async () => {
    const existing = template();
    const requests = templatesServer('manager', [existing]);
    renderApp('/pm/templates');
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Monthly pump check' }));
    const dialog = screen.getByRole('dialog');
    expect((within(dialog).getByLabelText('Name') as HTMLInputElement).value).toBe(
      'Monthly pump check',
    );
    expect(within(dialog).getAllByRole('group', { name: /^Step \d+$/ })).toHaveLength(2);
    change(dialog, 'Estimated minutes', '');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(requests.find((r) => r.method === 'PATCH')?.body).toEqual({
      version: 1,
      name: 'Monthly pump check',
      description: 'Lock out first.',
      checklist: existing.checklist,
      estimated_minutes: null,
    });
  });

  test('a taken name is explained', async () => {
    templatesServer('admin', [], (req) =>
      req.method === 'POST' ? apiError(409, 'NAME_TAKEN') : undefined,
    );
    renderApp('/pm/templates');
    fireEvent.click(await screen.findByRole('button', { name: 'Add template' }));
    const dialog = screen.getByRole('dialog');
    change(dialog, 'Name', 'Old check');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect((await within(dialog).findByRole('alert')).textContent).toContain(
      'possibly by an archived one',
    );
  });

  test('archive hides the template until "Show archived"; restore brings it back', async () => {
    templatesServer('admin', [template()]);
    renderApp('/pm/templates');
    fireEvent.click(await screen.findByRole('button', { name: 'Archive Monthly pump check' }));
    expect(await screen.findByText('No PM templates yet.')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Show archived'));
    fireEvent.click(await screen.findByRole('button', { name: 'Restore Monthly pump check' }));
    expect(await screen.findByRole('button', { name: 'Archive Monthly pump check' })).toBeTruthy();
  });

  test('a template used by active schedules cannot be archived', async () => {
    templatesServer('manager', [template()], (req) =>
      req.url.endsWith('/archive')
        ? apiError(409, 'TEMPLATE_IN_USE', { schedule_count: 3 })
        : undefined,
    );
    renderApp('/pm/templates');
    fireEvent.click(await screen.findByRole('button', { name: 'Archive Monthly pump check' }));
    expect((await screen.findByRole('alert')).textContent).toContain(
      '3 active PM schedules use this template',
    );
  });

  test('technicians read templates without changing them', async () => {
    templatesServer('technician', [template()]);
    renderApp('/pm/templates');
    fireEvent.click(await screen.findByRole('button', { name: 'View Monthly pump check' }));
    expect(screen.queryByRole('button', { name: 'Add template' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Archive/ })).toBeNull();
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByLabelText('Name').matches(':disabled')).toBe(true);
    expect(within(dialog).queryByRole('button', { name: 'Save' })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Add step' })).toBeNull();
    const form = dialog.querySelector('form') as HTMLFormElement;
    fireEvent.click(within(form).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  test('requesters are told the page is not for them', async () => {
    fakeServer('requester');
    renderApp('/pm/templates');
    expect(await screen.findByText('You do not have access to this page.')).toBeTruthy();
  });

  test('the PM page links to templates for staff', async () => {
    for (const role of ['admin', 'manager', 'technician'] as const) {
      templatesServer(role, []);
      renderApp('/pm');
      fireEvent.click(await screen.findByRole('link', { name: /PM templates/ }));
      expect(await screen.findByRole('heading', { name: 'PM templates' })).toBeTruthy();
      cleanup();
    }
  });

  test('requesters have no PM section', async () => {
    fakeServer('requester');
    renderApp('/pm');
    expect(await screen.findByText('You do not have access to this page.')).toBeTruthy();
  });
});
