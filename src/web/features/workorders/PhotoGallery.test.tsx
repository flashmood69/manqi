// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { PhotoReadError, resizePhoto } from '../../lib/image.ts';
import { apiError, type FakeRequest, fakeServer, json } from '../../testing.tsx';
import { PhotoGallery } from './PhotoGallery.tsx';

// jsdom has no canvas: resizing is replaced by a small JPEG (its logic is in image.test.ts).
vi.mock('../../lib/image.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/image.ts')>()),
  resizePhoto: vi.fn(
    async () => new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: 'image/jpeg' }),
  ),
}));

const WO = 'wo-1';

/** Answers uploads and attachments; `hold` may delay or replace an answer. */
function server(
  hold: (req: FakeRequest) => Promise<Response> | Response | undefined = () => undefined,
) {
  return fakeServer('technician', (req) => {
    const held = hold(req);
    if (held) return held;
    if (req.method === 'PUT' && req.url.startsWith('/api/v1/files/')) return json({}, 201);
    if (req.url === `/api/v1/work-orders/${WO}/photos`) return json({}, 201);
    return undefined;
  });
}

function renderGallery(mayAdd = true) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <PhotoGallery woId={WO} events={[]} timeZone="UTC" mayAdd={mayAdd} />
    </QueryClientProvider>,
  );
}

const photo = (name: string) => new File(['raw'], name, { type: 'image/jpeg' });
const puts = (requests: FakeRequest[]) => requests.filter((r) => r.method === 'PUT');
const attaches = (requests: FakeRequest[]) =>
  requests
    .filter((r) => r.url.endsWith('/photos'))
    .map((r) => r.body as { op_id: string; file_id: string });

/** Object URLs made for previews and released, in order. */
let created: string[] = [];
let revoked: string[] = [];

beforeEach(() => {
  vi.mocked(resizePhoto).mockClear();
  created = [];
  revoked = [];
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
    created.push(`blob:test/${created.length + 1}`);
    return created.at(-1) as string;
  });
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url) => {
    revoked.push(url);
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('choosing photos', () => {
  test('Take photo opens the rear camera; Choose photos takes several from the gallery', () => {
    server();
    renderGallery();
    const take = screen.getByLabelText('Take photo');
    expect(take.getAttribute('capture')).toBe('environment');
    expect(take.getAttribute('accept')).toBe('image/*');
    expect(take.hasAttribute('multiple')).toBe(false);
    const choose = screen.getByLabelText('Choose photos');
    expect(choose.hasAttribute('multiple')).toBe(true);
    expect(choose.hasAttribute('capture')).toBe(false);
  });

  test('without the right to execute there is nothing to add', () => {
    server();
    renderGallery(false);
    expect(screen.queryByLabelText('Take photo')).toBeNull();
    expect(screen.getByText('No photos yet.')).toBeTruthy();
  });

  test('choosing nothing changes nothing', () => {
    server();
    renderGallery();
    fireEvent.change(screen.getByLabelText('Choose photos'), { target: { files: [] } });
    expect(screen.queryByRole('list', { name: 'Photos being added' })).toBeNull();
  });
});

describe('adding photos', () => {
  test('each photo is resized, uploaded and attached once; its row then goes', async () => {
    const requests = server();
    renderGallery();
    fireEvent.change(screen.getByLabelText('Take photo'), { target: { files: [photo('a.jpg')] } });
    await waitFor(() => expect(attaches(requests)).toHaveLength(1));
    const [put] = puts(requests);
    expect(put?.body).toBeInstanceOf(Blob);
    expect(attaches(requests)[0]).toEqual({
      op_id: expect.any(String),
      file_id: put?.url.slice('/api/v1/files/'.length),
    });
    await waitFor(() =>
      expect(screen.queryByRole('list', { name: 'Photos being added' })).toBeNull(),
    );
    // Its preview was released.
    expect(revoked).toContain(created.at(-1));
  });

  test('the row shows the preview and each stage: uploading with progress, then saving', async () => {
    let releaseUpload: () => void = () => undefined;
    let releaseAttach: () => void = () => undefined;
    server((req) => {
      if (req.method === 'PUT') {
        return new Promise((resolve) => {
          releaseUpload = () => resolve(json({}, 201));
        });
      }
      if (req.url.endsWith('/photos')) {
        return new Promise((resolve) => {
          releaseAttach = () => resolve(json({}, 201));
        });
      }
      return undefined;
    });
    renderGallery();
    fireEvent.change(screen.getByLabelText('Choose photos'), {
      target: { files: [photo('a.jpg')] },
    });
    const rows = await screen.findByRole('list', { name: 'Photos being added' });
    expect(await within(rows).findByText('Uploading… 0%')).toBeTruthy();
    expect(
      within(rows).getByRole('progressbar', { name: 'Upload progress of Photo 1' }),
    ).toBeTruthy();
    expect(within(rows).getByRole('img', { name: 'Photo 1' }).getAttribute('src')).toMatch(
      /^blob:/,
    );
    releaseUpload();
    expect(await within(rows).findByText('Saving…')).toBeTruthy();
    releaseAttach();
    await waitFor(() =>
      expect(screen.queryByRole('list', { name: 'Photos being added' })).toBeNull(),
    );
  });

  test('a failure stops only that photo; Retry stores and attaches it once with the same ids', async () => {
    let failSecond = true;
    let putCount = 0;
    const requests = server((req) => {
      if (req.method === 'PUT') {
        putCount += 1;
        if (putCount === 2 && failSecond) {
          failSecond = false;
          return apiError(500, 'INTERNAL_ERROR');
        }
      }
      return undefined;
    });
    renderGallery();
    fireEvent.change(screen.getByLabelText('Choose photos'), {
      target: { files: [photo('a.jpg'), photo('b.jpg'), photo('c.jpg')] },
    });
    const retry = await screen.findByRole('button', { name: 'Retry Photo 2' });
    // Photos 1 and 3 went on and were saved.
    await waitFor(() => expect(attaches(requests)).toHaveLength(2));
    const [, failed, third] = puts(requests);
    expect(attaches(requests).map((a) => a.file_id)).not.toContain(failed?.url.split('/').at(-1));
    expect(attaches(requests)[1]?.file_id).toBe(third?.url.split('/').at(-1));
    expect(resizePhoto).toHaveBeenCalledTimes(3);

    fireEvent.click(retry);
    await waitFor(() => expect(attaches(requests)).toHaveLength(3));
    // The same file id again, and no second resize.
    expect(puts(requests).at(-1)?.url).toBe(failed?.url);
    expect(attaches(requests)[2]?.file_id).toBe(failed?.url.split('/').at(-1));
    expect(resizePhoto).toHaveBeenCalledTimes(3);
    await waitFor(() =>
      expect(screen.queryByRole('list', { name: 'Photos being added' })).toBeNull(),
    );
  });

  test('a failed attach is retried with the same op_id', async () => {
    let fail = true;
    const requests = server((req) => {
      if (req.url.endsWith('/photos') && fail) {
        fail = false;
        return apiError(503, 'INTERNAL_ERROR');
      }
      return undefined;
    });
    renderGallery();
    fireEvent.change(screen.getByLabelText('Take photo'), { target: { files: [photo('a.jpg')] } });
    fireEvent.click(await screen.findByRole('button', { name: 'Retry Photo 1' }));
    await waitFor(() => expect(attaches(requests)).toHaveLength(2));
    const [first, second] = attaches(requests);
    expect(second).toEqual(first);
  });

  test('no connection says so and can be retried', async () => {
    server((req) => (req.method === 'PUT' ? Promise.reject(new TypeError('offline')) : undefined));
    renderGallery();
    fireEvent.change(screen.getByLabelText('Take photo'), { target: { files: [photo('a.jpg')] } });
    expect(await screen.findByText('No connection. Retry when you are back online.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry Photo 1' })).toBeTruthy();
  });

  const READ = 'This image cannot be read. Choose a JPEG or PNG photo.';
  test.each([
    { name: 'unreadable', unreadable: true, status: 0, code: '', message: READ },
    {
      name: 'too large',
      unreadable: false,
      status: 413,
      code: 'PAYLOAD_TOO_LARGE',
      message: 'This photo is too large to upload.',
    },
    {
      name: 'not an image',
      unreadable: false,
      status: 415,
      code: 'UNSUPPORTED_MEDIA_TYPE',
      message: READ,
    },
  ])(
    '$name: explained, no Retry; Discard drops it',
    async ({ unreadable, status, code, message }) => {
      if (unreadable) vi.mocked(resizePhoto).mockRejectedValueOnce(new PhotoReadError());
      const requests = server((req) =>
        req.method === 'PUT' && status > 0 ? apiError(status, code) : undefined,
      );
      renderGallery();
      fireEvent.change(screen.getByLabelText('Take photo'), {
        target: { files: [photo('a.heic')] },
      });
      expect(await screen.findByText(message)).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Retry Photo 1' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Discard Photo 1' }));
      expect(screen.queryByRole('list', { name: 'Photos being added' })).toBeNull();
      expect(attaches(requests)).toHaveLength(0);
    },
  );

  test('a closed work order takes no more photos', async () => {
    server((req) => (req.url.endsWith('/photos') ? apiError(409, 'WO_CLOSED') : undefined));
    renderGallery();
    fireEvent.change(screen.getByLabelText('Take photo'), { target: { files: [photo('a.jpg')] } });
    expect(await screen.findByText(/closed/i)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry Photo 1' })).toBeNull();
  });

  test('another error is shown and may be retried', async () => {
    server((req) => (req.url.endsWith('/photos') ? apiError(400, 'VALIDATION_FAILED') : undefined));
    renderGallery();
    fireEvent.change(screen.getByLabelText('Take photo'), { target: { files: [photo('a.jpg')] } });
    expect(await screen.findByRole('button', { name: 'Retry Photo 1' })).toBeTruthy();
  });

  test('leaving the page releases the previews of unsaved photos', async () => {
    server((req) => (req.method === 'PUT' ? apiError(500, 'INTERNAL_ERROR') : undefined));
    const view = renderGallery();
    fireEvent.change(screen.getByLabelText('Take photo'), { target: { files: [photo('a.jpg')] } });
    await screen.findByRole('button', { name: 'Retry Photo 1' });
    const preview = created.at(-1);
    expect(revoked).not.toContain(preview);
    view.unmount();
    expect(revoked).toContain(preview);
  });
});
