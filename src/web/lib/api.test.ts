// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from 'vitest';
import { ApiError, uploadFile } from './api.ts';

/** A controllable XMLHttpRequest: the test decides what happens after send(). */
class ScriptedXhr {
  static last: ScriptedXhr | null = null;
  method = '';
  url = '';
  headers: Record<string, string> = {};
  body: unknown = null;
  status = 0;
  responseText = '';
  upload: { onprogress: ((event: Partial<ProgressEvent>) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  ontimeout: (() => void) | null = null;
  constructor() {
    ScriptedXhr.last = this;
  }
  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }
  setRequestHeader(name: string, value: string) {
    this.headers[name] = value;
  }
  send(body: unknown) {
    this.body = body;
  }
  answer(status: number, body: unknown) {
    this.status = status;
    this.responseText = JSON.stringify(body);
    this.onload?.();
  }
}

function sent(): ScriptedXhr {
  const xhr = ScriptedXhr.last;
  if (!xhr) throw new Error('no request');
  return xhr;
}

afterEach(() => {
  vi.unstubAllGlobals();
  ScriptedXhr.last = null;
});

describe('uploadFile', () => {
  test('PUTs the raw file with its type, reports progress, and returns the answer', async () => {
    vi.stubGlobal('XMLHttpRequest', ScriptedXhr);
    const progress: number[] = [];
    const file = new Blob(['jpeg'], { type: 'image/jpeg' });
    const done = uploadFile<{ id: string }>('f1', file, (p) => progress.push(p));
    const xhr = sent();
    expect([xhr.method, xhr.url, xhr.headers, xhr.body]).toEqual([
      'PUT',
      '/api/v1/files/f1',
      { 'content-type': 'image/jpeg' },
      file,
    ]);
    xhr.upload.onprogress?.({ lengthComputable: true, loaded: 1, total: 4 });
    xhr.upload.onprogress?.({ lengthComputable: false, loaded: 2, total: 0 });
    xhr.upload.onprogress?.({ lengthComputable: true, loaded: 0, total: 0 });
    xhr.upload.onprogress?.({ lengthComputable: true, loaded: 4, total: 4 });
    xhr.answer(201, { id: 'f1' });
    expect(await done).toEqual({ id: 'f1' });
    expect(progress).toEqual([0.25, 1]);
  });

  test('works without a progress callback', async () => {
    vi.stubGlobal('XMLHttpRequest', ScriptedXhr);
    const done = uploadFile('f1', new Blob(['x'], { type: 'image/png' }));
    sent().upload.onprogress?.({ lengthComputable: true, loaded: 1, total: 1 });
    sent().answer(200, { id: 'f1' });
    expect(await done).toEqual({ id: 'f1' });
  });

  test("the server's error becomes an ApiError with its code", async () => {
    vi.stubGlobal('XMLHttpRequest', ScriptedXhr);
    const done = uploadFile('f1', new Blob(['x'], { type: 'image/png' }));
    sent().answer(413, { error: { code: 'PAYLOAD_TOO_LARGE', message: 'too large', details: {} } });
    await expect(done).rejects.toMatchObject({ status: 413, code: 'PAYLOAD_TOO_LARGE' });
  });

  test.each(['onerror', 'onabort', 'ontimeout'] as const)('%s is a network error', async (kind) => {
    vi.stubGlobal('XMLHttpRequest', ScriptedXhr);
    const done = uploadFile('f1', new Blob(['x'], { type: 'image/png' }));
    sent()[kind]?.();
    const err = await done.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 0, code: 'NETWORK' });
  });

  test('a load without a status is a network error', async () => {
    vi.stubGlobal('XMLHttpRequest', ScriptedXhr);
    const done = uploadFile('f1', new Blob(['x'], { type: 'image/png' }));
    sent().onload?.();
    await expect(done).rejects.toMatchObject({ code: 'NETWORK' });
  });
});
