// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { apiError, type FakeRequest, json, renderApp } from '../../testing.tsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const OPEN = { id: '019a8c7e-0000-7000-8000-00000000a001', name: 'Open plant', needs_pin: false };
const PIN = { id: '019a8c7e-0000-7000-8000-00000000a002', name: 'PIN plant', needs_pin: true };
const PLUMBING = { id: '019a8c7e-0000-7000-8000-0000000000c1', label: 'Plumbing' };
const HALL = { id: '019a8c7e-0000-7000-8000-0000000000b1', code: 'HALL-1', name: 'Hall one' };
const CREATED = { number: 42, status_url: 'https://report.example.test/r/abcdefghijklmnopqrstuv' };

/** An anonymous visitor: /auth/me says signed out; `handler` answers the portal API. */
function anonymous(handler: (req: FakeRequest) => Response | undefined) {
  const requests: FakeRequest[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const req = {
      method: init?.method ?? 'GET',
      url,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    };
    requests.push(req);
    if (url === '/api/v1/auth/me') return apiError(401, 'UNAUTHENTICATED');
    return handler(req) ?? apiError(404, 'NOT_FOUND');
  });
  return requests;
}

function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

describe('/request: reports without a label', () => {
  test('one open site: search an asset, fill in, send; the reference and status link', async () => {
    const requests = anonymous((req) => {
      if (req.url === '/api/v1/public/form') {
        return json({ sites: [OPEN], categories: [PLUMBING] });
      }
      if (req.url === '/api/v1/public/assets/search') return json([HALL]);
      if (req.url === '/api/v1/public/requests') return json(CREATED, 201);
      return undefined;
    });
    renderApp('/request');
    expect(await screen.findByRole('heading', { name: 'Report a problem' })).toBeTruthy();
    const send = (await screen.findByRole('button', { name: 'Send report' })) as HTMLButtonElement;
    // One site: nothing to choose, no PIN.
    expect(screen.queryByLabelText('Site')).toBeNull();
    expect(screen.queryByLabelText('Site PIN')).toBeNull();
    expect(send.disabled).toBe(true);

    fill('Search assets', 'ha');
    fireEvent.click(await screen.findByRole('button', { name: 'Choose HALL-1 · Hall one' }));
    fill('What kind of problem?', PLUMBING.id);
    fill('What is the problem?', 'Water on the floor');
    fill('Your name', 'Pat Visitor');
    fill('Phone or email (optional)', 'ext. 42');
    fireEvent.click(send);

    expect(await screen.findByText('Thank you. Your report was sent.')).toBeTruthy();
    expect(screen.getByText('Your reference is RQ-000042.')).toBeTruthy();
    expect(screen.getByRole('link', { name: CREATED.status_url }).getAttribute('href')).toBe(
      CREATED.status_url,
    );
    expect(requests.find((r) => r.url === '/api/v1/public/requests')?.body).toEqual({
      op_id: expect.any(String),
      site_id: OPEN.id,
      asset_id: HALL.id,
      category_id: PLUMBING.id,
      reporter_name: 'Pat Visitor',
      reporter_contact: 'ext. 42',
      description: 'Water on the floor',
      website: '',
    });
  });

  test('the honeypot is hidden from people and screen readers', async () => {
    anonymous((req) =>
      req.url === '/api/v1/public/form' ? json({ sites: [OPEN], categories: [] }) : undefined,
    );
    renderApp('/request');
    await screen.findByLabelText('Your name');
    const honeypot = document.getElementById('portal-website') as HTMLInputElement;
    expect(honeypot.tabIndex).toBe(-1);
    expect(honeypot.closest('[aria-hidden="true"]')).toBeTruthy();
  });

  test('a site with a PIN: the PIN goes with the search and the report; a wrong PIN is explained', async () => {
    const requests = anonymous((req) => {
      if (req.url === '/api/v1/public/form') return json({ sites: [OPEN, PIN], categories: [] });
      if (req.url === '/api/v1/public/assets/search') return json([]);
      if (req.url === '/api/v1/public/requests') return apiError(403, 'PORTAL_PIN_WRONG');
      return undefined;
    });
    renderApp('/request');
    fill(await screen.findByLabelText('Site').then(() => 'Site'), PIN.id);
    expect(screen.queryByLabelText('Search assets')).toBeNull();
    fill('Site PIN', '4711');
    fill('Search assets', 'bo');
    expect(await screen.findByText('No matching asset.')).toBeTruthy();
    expect(requests.find((r) => r.url === '/api/v1/public/assets/search')?.body).toEqual({
      site_id: PIN.id,
      q: 'bo',
      pin: '4711',
    });
    fill('What is the problem?', 'Cold');
    fill('Your name', 'Pat');
    fireEvent.click(screen.getByRole('button', { name: 'Send report' }));
    expect(await screen.findByText('The PIN is not correct.')).toBeTruthy();
    expect(requests.find((r) => r.url === '/api/v1/public/requests')?.body).toMatchObject({
      pin: '4711',
    });
  });

  test('too many reports are explained; no site takes reports without a label', async () => {
    anonymous((req) => {
      if (req.url === '/api/v1/public/form') return json({ sites: [OPEN], categories: [] });
      if (req.url === '/api/v1/public/requests') return apiError(429, 'RATE_LIMITED');
      return undefined;
    });
    renderApp('/request');
    fill(
      await screen.findByLabelText('What is the problem?').then(() => 'What is the problem?'),
      'x',
    );
    fill('Your name', 'Pat');
    fireEvent.click(screen.getByRole('button', { name: 'Send report' }));
    expect(await screen.findByText(/Too many reports from this connection/)).toBeTruthy();
    cleanup();
    anonymous((req) =>
      req.url === '/api/v1/public/form' ? json({ sites: [], categories: [] }) : undefined,
    );
    renderApp('/request');
    expect(await screen.findByText(/Reporting without a label is not available here/)).toBeTruthy();
  });
});

describe('/a/:code without a session', () => {
  test('a valid label: the asset is shown and the report carries the label', async () => {
    const requests = anonymous((req) => {
      if (req.url.startsWith('/api/v1/public/labels/P-101')) {
        return json({
          result: 'form',
          site: { id: OPEN.id, name: 'Open plant' },
          asset: { id: HALL.id, code: 'P-101', name: 'Feed pump' },
          categories: [],
          staff_url: 'https://manqi.test/login?next=%2Fa%2FP-101',
        });
      }
      if (req.url === '/api/v1/public/requests') return json(CREATED, 201);
      return undefined;
    });
    renderApp('/a/P-101?k=abcdEFGH12345678');
    expect(await screen.findByText('Feed pump', { exact: false })).toBeTruthy();
    fill('What is the problem?', 'Leaking');
    fill('Your name', 'Pat');
    fireEvent.click(screen.getByRole('button', { name: 'Send report' }));
    await screen.findByText('Thank you. Your report was sent.');
    expect(requests.find((r) => r.url === '/api/v1/public/requests')?.body).toMatchObject({
      label: { asset_id: HALL.id, k: 'abcdEFGH12345678' },
    });
  });

  test('an unchecked label falls back to the form without a label; a closed site says so', async () => {
    anonymous((req) => {
      if (req.url.startsWith('/api/v1/public/labels/')) {
        return json({ result: 'unsigned', staff_url: 'https://manqi.test/login' });
      }
      if (req.url === '/api/v1/public/form') return json({ sites: [OPEN], categories: [] });
      return undefined;
    });
    renderApp('/a/P-101');
    expect(await screen.findByText(/This label could not be checked/)).toBeTruthy();
    expect(await screen.findByLabelText('Search assets')).toBeTruthy();
    cleanup();
    anonymous((req) =>
      req.url.startsWith('/api/v1/public/labels/')
        ? json({ result: 'closed', staff_url: 'https://manqi.test/login' })
        : undefined,
    );
    renderApp('/a/P-101?k=x');
    expect(
      await screen.findByText(/This site does not take reports through this page/),
    ).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Staff: open in ManQI' })).toBeTruthy();
  });
});

describe('/r/:token', () => {
  test('the status in plain words, the site and the date in its time zone', async () => {
    anonymous((req) =>
      req.url === '/api/v1/public/requests/abcdefghijklmnopqrstuv'
        ? json({
            number: 42,
            status: 'accepted',
            site_name: 'Open plant',
            time_zone: 'Europe/Rome',
            created_at: '2026-11-15T09:00:00.000Z',
          })
        : undefined,
    );
    renderApp('/r/abcdefghijklmnopqrstuv');
    expect(await screen.findByRole('heading', { name: 'Report RQ-000042' })).toBeTruthy();
    expect(screen.getByText(/Accepted: maintenance has planned the work/)).toBeTruthy();
    expect(screen.getByText('Open plant')).toBeTruthy();
    expect(screen.getByText('Nov 15, 2026, 10:00 AM')).toBeTruthy();
  });

  test('an unknown link', async () => {
    anonymous(() => undefined);
    renderApp('/r/abcdefghijklmnopqrstuv');
    await waitFor(() => expect(screen.getByText(/No report has this link/)).toBeTruthy());
  });
});
