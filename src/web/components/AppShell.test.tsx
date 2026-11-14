// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, test } from 'vitest';
import { routes } from '../router.tsx';

afterEach(cleanup);

function renderAt(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(<RouterProvider router={router} />);
  return router;
}

function linkNames(nav: HTMLElement): string[] {
  return within(nav)
    .getAllByRole('link')
    .map((a) => a.textContent ?? '');
}

describe('AppShell', () => {
  test('desktop sidebar lists every section in order', () => {
    renderAt('/');
    const sidebar = screen.getByRole('navigation', { name: 'Main navigation' });
    expect(linkNames(sidebar)).toEqual([
      'Dashboard',
      'Work orders',
      'Requests',
      'Assets',
      'Preventive maintenance',
      'Parts',
      'Alerts',
      'Reports',
      'Admin',
    ]);
  });

  test('phone bar is technician-first, followed by More', () => {
    renderAt('/');
    const bar = screen.getByRole('navigation', { name: 'Quick navigation' });
    expect(linkNames(bar)).toEqual(['My work', 'Scan QR', 'Requests', 'Assets']);
    expect(within(bar).getByRole('button', { name: 'More' })).toBeTruthy();
  });

  test('marks the current section; the dashboard only at /', () => {
    renderAt('/work-orders');
    const sidebar = screen.getByRole('navigation', { name: 'Main navigation' });
    expect(
      within(sidebar).getByRole('link', { name: 'Work orders' }).getAttribute('aria-current'),
    ).toBe('page');
    expect(
      within(sidebar).getByRole('link', { name: 'Dashboard' }).getAttribute('aria-current'),
    ).toBeNull();
  });

  test('each section shows a placeholder with its milestone', () => {
    renderAt('/assets');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Assets');
    expect(screen.getByText('This section arrives in milestone M3.')).toBeTruthy();
  });

  test('phone-only sections are routable', () => {
    renderAt('/scan');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Scan QR');
  });

  test('unknown addresses show "Page not found" with a way back', () => {
    renderAt('/no/such/page');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Page not found');
    expect(screen.getByRole('link', { name: 'Go to the dashboard' }).getAttribute('href')).toBe(
      '/',
    );
  });

  test('"More" opens all sections; choosing one navigates and closes the dialog', () => {
    const router = renderAt('/my-work');
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    const dialog = screen.getByRole('dialog', { name: 'All sections' });
    expect(linkNames(dialog)).toHaveLength(9);

    fireEvent.click(within(dialog).getByRole('link', { name: 'Parts' }));
    expect(router.state.location.pathname).toBe('/parts');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  test('has a skip link to the main content', () => {
    renderAt('/');
    expect(screen.getByRole('link', { name: 'Skip to content' }).getAttribute('href')).toBe(
      '#main',
    );
    expect(document.getElementById('main')?.tagName).toBe('MAIN');
  });
});
