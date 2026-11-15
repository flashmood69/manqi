// @vitest-environment jsdom
// Scanned labels (/a/:code, B-29) and printing labels (B-36).
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { apiError, fakeServer, json, renderApp } from '../../testing.tsx';
import { assetServer, HALL, PRESS, SITE_A } from './fake.ts';

let savedAs: string[] = [];

beforeEach(() => {
  savedAs = [];
  // jsdom has no object URLs and does not download: record what would be saved.
  vi.stubGlobal(
    'URL',
    Object.assign(URL, { createObjectURL: () => 'blob:labels', revokeObjectURL: () => {} }),
  );
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    savedAs.push(this.download);
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function pdf(): Response {
  return new Response('%PDF-1.7', {
    status: 200,
    headers: {
      'content-type': 'application/pdf',
      'content-disposition': 'attachment; filename="asset-labels-20261115T090000Z.pdf"',
    },
  });
}

describe('/a/:code (scanned label)', () => {
  test('staff of the site go to the asset page; the label token stays out of the API call', async () => {
    const requests = fakeServer('technician', (req) =>
      req.url.startsWith('/api/v1/assets/resolve')
        ? json({ result: 'asset', asset_id: PRESS.id })
        : undefined,
    );
    const router = renderApp('/a/p-101?k=abcdEFGH12345678');
    await waitFor(() => expect(router.state.location.pathname).toBe(`/assets/${PRESS.id}`));
    expect(requests.some((r) => r.url === '/api/v1/assets/resolve?code=p-101')).toBe(true);
  });

  test('a requester of the site gets the report form with the asset preselected', async () => {
    fakeServer('requester', (req) =>
      req.url.startsWith('/api/v1/sites')
        ? json({ items: [SITE_A], total: 1 })
        : req.url.startsWith('/api/v1/lookups')
          ? json({ items: [], total: 0 })
          : req.url.startsWith('/api/v1/work-requests/defaults')
            ? json({ category_id: null })
            : req.url.startsWith('/api/v1/assets/resolve')
              ? json({
                  result: 'request',
                  asset: {
                    id: PRESS.id,
                    site_id: SITE_A.id,
                    code: 'P-101',
                    name: 'Feed pump',
                    kind: 'equipment',
                  },
                })
              : undefined,
    );
    renderApp('/a/P-101');
    expect(await screen.findByRole('heading', { name: 'Report a problem' })).toBeTruthy();
    expect(screen.getByText('P-101')).toBeTruthy();
    expect(screen.getByText(/Feed pump/)).toBeTruthy();
    expect(screen.getByLabelText('What is the problem?')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Send report' })).toBeTruthy();
  });

  test('no access (another site or unknown label), when the portal does not help', async () => {
    const requests = fakeServer('manager', (req) =>
      req.url.startsWith('/api/v1/assets/resolve')
        ? json({ result: 'no_access' })
        : req.url.startsWith('/api/v1/public/labels/')
          ? json({ result: 'closed', staff_url: 'https://manqi.test/login' })
          : undefined,
    );
    renderApp('/a/P-101?k=abcdEFGH12345678');
    expect(
      await screen.findByRole('heading', { name: 'You do not have access to this asset' }),
    ).toBeTruthy();
    expect(requests.some((r) => r.url === '/api/v1/public/labels/P-101?k=abcdEFGH12345678')).toBe(
      true,
    );
  });

  test('no access, but a valid label of a portal site: the public form (B-29)', async () => {
    fakeServer('manager', (req) =>
      req.url.startsWith('/api/v1/assets/resolve')
        ? json({ result: 'no_access' })
        : req.url.startsWith('/api/v1/public/labels/')
          ? json({
              result: 'form',
              site: { id: SITE_A.id, name: 'Alpha plant' },
              asset: { id: PRESS.id, code: 'P-101', name: 'Feed pump' },
              categories: [],
              staff_url: 'https://manqi.test/login',
            })
          : undefined,
    );
    renderApp('/a/P-101?k=abcdEFGH12345678');
    expect(await screen.findByRole('heading', { name: 'Report a problem' })).toBeTruthy();
    expect(screen.getByLabelText('Your name')).toBeTruthy();
    // Already signed in: no staff link.
    expect(screen.queryByRole('link', { name: 'Staff: open in ManQI' })).toBeNull();
  });

  test('signed out: the public report form with the staff link (B-27, B-28)', async () => {
    vi.stubGlobal('fetch', async (url: string) =>
      url === '/api/v1/auth/me'
        ? apiError(401, 'UNAUTHENTICATED')
        : url === '/api/v1/public/labels/P-101?k=abcdEFGH12345678'
          ? json({
              result: 'form',
              site: { id: SITE_A.id, name: 'Alpha plant' },
              asset: { id: PRESS.id, code: 'P-101', name: 'Feed pump' },
              categories: [],
              staff_url: 'https://manqi.test/login?next=%2Fa%2FP-101',
            })
          : apiError(404, 'NOT_FOUND'),
    );
    const router = renderApp('/a/P-101?k=abcdEFGH12345678');
    expect(await screen.findByRole('heading', { name: 'Report a problem' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/a/P-101');
    expect(screen.getByRole('link', { name: 'Staff: open in ManQI' }).getAttribute('href')).toBe(
      'https://manqi.test/login?next=%2Fa%2FP-101',
    );
  });

  test('behind a portal-only proxy (/auth/me blocked): still the public form (B-27)', async () => {
    vi.stubGlobal('fetch', async (url: string) =>
      url === '/api/v1/auth/me'
        ? new Response('<html>Not found</html>', { status: 404 })
        : url.startsWith('/api/v1/public/labels/')
          ? json({ result: 'closed', staff_url: 'https://manqi.test/login' })
          : apiError(404, 'NOT_FOUND'),
    );
    renderApp('/a/P-101?k=abcdEFGH12345678');
    expect(
      await screen.findByText(/This site does not take reports through this page/),
    ).toBeTruthy();
  });
});

describe('printing labels', () => {
  test('from the list: the current filters, a start position, the PDF saved', async () => {
    const requests = assetServer('manager', [structuredClone(HALL), structuredClone(PRESS)], {
      onWrite: (req) => (req.url.startsWith('/api/v1/assets/labels.pdf') ? pdf() : undefined),
    });
    renderApp('/assets?q=e');
    fireEvent.click(await screen.findByRole('button', { name: 'Print labels for this list' }));
    const dialog = screen.getByRole('dialog', { name: 'Print labels' });
    expect(within(dialog).getByText('2 labels')).toBeTruthy();
    expect(within(dialog).getByText('1 sheet')).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText('Start at position'), {
      target: { value: '24' },
    });
    expect(within(dialog).getByText('2 sheets')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Download PDF' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(requests.find((r) => r.url.startsWith('/api/v1/assets/labels.pdf'))?.url).toBe(
      '/api/v1/assets/labels.pdf?sort=code&q=e&start=24',
    );
    expect(savedAs).toEqual(['asset-labels-20261115T090000Z.pdf']);
  });

  test('a start position outside 1–24 cannot be sent', async () => {
    assetServer('manager', [structuredClone(PRESS)]);
    renderApp('/assets');
    fireEvent.click(await screen.findByRole('button', { name: 'Print labels for this list' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Start at position'), {
      target: { value: '25' },
    });
    expect(
      (within(dialog).getByRole('button', { name: 'Download PDF' }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  test('technicians cannot print', async () => {
    assetServer('technician', [structuredClone(PRESS)]);
    renderApp('/assets');
    await screen.findByRole('link', { name: 'P-101' });
    expect(screen.queryByRole('button', { name: 'Print labels for this list' })).toBeNull();
  });

  test('on the asset page: the QR code and one label; a refusal is explained', async () => {
    const requests = assetServer('manager', [structuredClone(HALL), structuredClone(PRESS)], {
      onWrite: (req) =>
        req.url.startsWith('/api/v1/assets/labels.pdf')
          ? apiError(400, 'VALIDATION_FAILED', { issues: [] })
          : undefined,
    });
    renderApp(`/assets/${PRESS.id}`);
    const qr = await screen.findByRole('img', { name: 'QR code of the label for P-101' });
    expect(qr.getAttribute('src')).toBe(`/api/v1/assets/${PRESS.id}/qr.svg?v=P-101`);
    fireEvent.click(screen.getByRole('button', { name: 'Print label' }));
    const dialog = screen.getByRole('dialog', { name: 'Print labels' });
    expect(within(dialog).getByText('1 label')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Download PDF' }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe(
      'The labels could not be prepared. Try again.',
    );
    expect(requests.find((r) => r.url.startsWith('/api/v1/assets/labels.pdf'))?.url).toBe(
      `/api/v1/assets/labels.pdf?id=${PRESS.id}&start=1`,
    );
    expect(savedAs).toEqual([]);
  });

  test('technicians see no label section', async () => {
    assetServer('technician', [structuredClone(HALL), structuredClone(PRESS)]);
    renderApp(`/assets/${PRESS.id}`);
    await screen.findByRole('heading', { level: 1, name: 'Feed pump' });
    expect(screen.queryByRole('img', { name: /QR code/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Print label' })).toBeNull();
  });
});
