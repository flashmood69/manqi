// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { type FakeRequest, fakeServer, json, renderApp } from '../../testing.tsx';
import { SITE_A } from '../assets/fake.ts';
import * as camera from './camera.ts';
import { createQrDetector, type QrDetector } from './detector.ts';

vi.mock('./camera.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./camera.ts')>()),
  cameraSupported: vi.fn(() => true),
  openCamera: vi.fn(),
  stopCamera: vi.fn(),
}));
vi.mock('./detector.ts', () => ({ createQrDetector: vi.fn() }));

const STREAM = { getTracks: () => [] } as unknown as MediaStream;

/** A detector that answers each read with the next list of values (the last one repeats). */
function detector(...reads: string[][]): QrDetector & { detect: ReturnType<typeof vi.fn> } {
  let i = 0;
  return {
    detect: vi.fn(async () => {
      const values = reads[Math.min(i, reads.length - 1)] ?? [];
      i += 1;
      return values.map((rawValue) => ({ rawValue }));
    }),
  };
}

let requests: FakeRequest[] = [];

beforeEach(() => {
  vi.mocked(createQrDetector).mockReset();
  vi.mocked(camera.openCamera).mockReset();
  vi.mocked(camera.cameraSupported).mockReturnValue(true);
  vi.mocked(camera.openCamera).mockResolvedValue(STREAM);
  vi.mocked(camera.stopCamera).mockClear();
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  // The asset resolver behind /a/<CODE> (B-29): staff go to the asset page.
  requests = fakeServer(
    'technician',
    (req) => {
      if (req.url.startsWith('/api/v1/assets/resolve')) {
        return json({ result: 'asset', asset_id: 'asset-1' });
      }
      if (req.url.startsWith('/api/v1/sites')) return json({ items: [SITE_A], total: 1 });
      return undefined;
    },
    { siteIds: [SITE_A.id] },
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('scanning', () => {
  test('a ManQI label opens its asset through /a/<CODE>, and the camera stops', async () => {
    vi.mocked(createQrDetector).mockResolvedValue(
      detector([], ['https://report.example.test/a/pump-101?k=token']),
    );
    const router = renderApp('/scan');
    expect(await screen.findByText('Point the camera at an asset label.')).toBeTruthy();
    await waitFor(() => expect(router.state.location.pathname).toBe('/assets/asset-1'));
    expect(requests.some((r) => r.url.includes('/assets/resolve?code=PUMP-101'))).toBe(true);
    expect(camera.stopCamera).toHaveBeenCalledWith(STREAM);
  });

  test('a foreign QR code is named, and scanning goes on', async () => {
    const reads = detector(['WIFI:S:guest;;'], ['https://x.example.test/a/P-1']);
    vi.mocked(createQrDetector).mockResolvedValue(reads);
    const router = renderApp('/scan');
    expect(await screen.findByText(/This is not a ManQI asset label/)).toBeTruthy();
    await waitFor(() => expect(router.state.location.pathname).toBe('/assets/asset-1'));
  });

  test('a frame that cannot be read is skipped', async () => {
    const reads = detector(['P-1']);
    reads.detect.mockRejectedValueOnce(new Error('not ready'));
    vi.mocked(createQrDetector).mockResolvedValue(reads);
    const router = renderApp('/scan');
    await waitFor(() => expect(router.state.location.pathname).toBe('/assets/asset-1'));
  });

  test('leaving the page stops the camera and the reading', async () => {
    const reads = detector([]);
    vi.mocked(createQrDetector).mockResolvedValue(reads);
    const router = renderApp('/scan');
    await waitFor(() => expect(reads.detect).toHaveBeenCalled());
    await router.navigate('/');
    await waitFor(() => expect(camera.stopCamera).toHaveBeenCalledWith(STREAM));
    const calls = reads.detect.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(reads.detect.mock.calls.length).toBe(calls);
  });
});

describe('when the camera cannot be used', () => {
  test('denied: explains how to allow it, and Try again asks again', async () => {
    vi.mocked(camera.openCamera)
      .mockRejectedValueOnce(new DOMException('no', 'NotAllowedError'))
      .mockResolvedValue(STREAM);
    vi.mocked(createQrDetector).mockResolvedValue(detector([]));
    renderApp('/scan');
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Allow camera access for this site in the browser settings',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Point the camera at an asset label.')).toBeTruthy();
    expect(camera.openCamera).toHaveBeenCalledTimes(2);
  });

  test('no camera, busy, or a scanner that fails to load: said plainly, the camera released', async () => {
    vi.mocked(camera.openCamera).mockRejectedValueOnce(new DOMException('x', 'NotFoundError'));
    renderApp('/scan');
    expect((await screen.findByRole('alert')).textContent).toContain('No camera was found');
    cleanup();

    vi.mocked(camera.openCamera).mockRejectedValueOnce(new DOMException('x', 'NotReadableError'));
    renderApp('/scan');
    expect((await screen.findByRole('alert')).textContent).toContain('in use by another app');
    cleanup();

    vi.mocked(createQrDetector).mockRejectedValueOnce(new Error('wasm blocked'));
    renderApp('/scan');
    expect((await screen.findByRole('alert')).textContent).toContain('could not start');
    expect(camera.stopCamera).toHaveBeenCalledWith(STREAM);
  });

  test('not supported (e.g. plain http): no camera request, no Try again', async () => {
    vi.mocked(camera.cameraSupported).mockReturnValue(false);
    renderApp('/scan');
    expect((await screen.findByRole('alert')).textContent).toContain('secure (HTTPS) connection');
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(camera.openCamera).not.toHaveBeenCalled();
  });

  test('a camera granted after the page was left is released at once', async () => {
    let grant: (stream: MediaStream) => void = () => undefined;
    // Every request waits for the same answer (React may run the effect twice in development).
    vi.mocked(camera.openCamera).mockReturnValue(
      new Promise((resolve) => {
        grant = resolve;
      }),
    );
    const router = renderApp('/scan');
    await waitFor(() => expect(camera.openCamera).toHaveBeenCalled());
    await router.navigate('/');
    await waitFor(() => expect(screen.queryByLabelText('Asset code')).toBeNull());
    grant(STREAM);
    await waitFor(() => expect(camera.stopCamera).toHaveBeenCalledWith(STREAM));
    expect(createQrDetector).not.toHaveBeenCalled();
  });
});

describe('typing the code', () => {
  beforeEach(() => {
    vi.mocked(camera.cameraSupported).mockReturnValue(false);
  });

  test('a typed code or pasted label URL opens the asset', async () => {
    const router = renderApp('/scan');
    const field = await screen.findByLabelText('Asset code');
    fireEvent.change(field, { target: { value: 'pump-101' } });
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/assets/asset-1'));
  });

  test('something that is not a code says what to type', async () => {
    renderApp('/scan');
    const field = await screen.findByLabelText('Asset code');
    expect((screen.getByRole('button', { name: 'Open' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(field, { target: { value: 'not a code' } });
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    expect(await screen.findByText(/Enter the asset code as printed/)).toBeTruthy();
    expect(field.getAttribute('aria-invalid')).toBe('true');
    fireEvent.change(field, { target: { value: 'P-1' } });
    expect(screen.queryByText(/Enter the asset code as printed/)).toBeNull();
  });
});
