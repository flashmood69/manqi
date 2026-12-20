// @vitest-environment jsdom
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { PermissionSettings } from '../../shared/domain/permissions.ts';
import { apiError, type FakeRequest, fakeServer, json, renderApp } from '../testing.tsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Admin › Technician permissions (B-110)', () => {
  test('shows the stored rules and saves both', async () => {
    let state: PermissionSettings = {
      technician_create_corrective: true,
      technician_execute_any: false,
    };
    const requests = fakeServer('admin', (req: FakeRequest) => {
      if (req.url !== '/api/v1/settings/permissions') return undefined;
      if (req.method === 'PUT') state = req.body as PermissionSettings;
      return json(state);
    });
    renderApp('/admin/permissions');
    const form = await screen.findByRole('form', { name: 'Technician permissions' });
    const create = within(form).getByLabelText<HTMLInputElement>(
      'Technicians may create corrective work orders',
    );
    const any = within(form).getByLabelText<HTMLInputElement>(
      'Technicians may work on any work order of their sites',
    );
    expect(create.checked).toBe(true);
    expect(any.checked).toBe(false);

    fireEvent.click(create);
    fireEvent.click(any);
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    expect(await within(form).findByRole('status')).toHaveProperty('textContent', 'Saved.');
    const put = requests.find((r) => r.method === 'PUT');
    expect(put?.body).toEqual({
      technician_create_corrective: false,
      technician_execute_any: true,
    });
  });

  test('a failed save says so and keeps the choice', async () => {
    fakeServer('admin', (req: FakeRequest) => {
      if (req.url !== '/api/v1/settings/permissions') return undefined;
      if (req.method === 'PUT') return apiError(500, 'INTERNAL');
      return json({ technician_create_corrective: true, technician_execute_any: false });
    });
    renderApp('/admin/permissions');
    const form = await screen.findByRole('form', { name: 'Technician permissions' });
    const any = within(form).getByLabelText<HTMLInputElement>(
      'Technicians may work on any work order of their sites',
    );
    fireEvent.click(any);
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    expect((await within(form).findByRole('status')).textContent).not.toBe('Saved.');
    expect(any.checked).toBe(true);
  });

  test('only admins: a manager sees no form and the page asks nothing', async () => {
    const requests = fakeServer('manager');
    renderApp('/admin/permissions');
    expect(await screen.findByText('You do not have access to this page.')).toBeTruthy();
    expect(requests.some((r) => r.url === '/api/v1/settings/permissions')).toBe(false);
  });
});
