// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cameraProblem, cameraSupported, openCamera, stopCamera } from './camera.ts';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('cameraProblem', () => {
  test('names the problem from the DOMException', () => {
    const problem = (name: string) => cameraProblem(new DOMException('x', name));
    expect(problem('NotAllowedError')).toBe('denied');
    expect(problem('SecurityError')).toBe('denied');
    expect(problem('NotFoundError')).toBe('no_camera');
    expect(problem('OverconstrainedError')).toBe('no_camera');
    expect(problem('NotReadableError')).toBe('busy');
    expect(problem('AbortError')).toBe('busy');
    expect(problem('TypeError')).toBe('failed');
    expect(cameraProblem(new Error('wasm blocked'))).toBe('failed');
    expect(cameraProblem('odd')).toBe('failed');
  });
});

describe('the camera', () => {
  test('is supported only in a secure context with getUserMedia', () => {
    vi.stubGlobal('isSecureContext', false);
    expect(cameraSupported()).toBe(false);
    vi.stubGlobal('isSecureContext', true);
    expect(cameraSupported()).toBe(false);
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn() } });
    expect(cameraSupported()).toBe(true);
  });

  test('asks for the rear camera without sound, and stops every track', async () => {
    const stream = { getTracks: () => [{ stop: vi.fn() }, { stop: vi.fn() }] };
    const getUserMedia = vi.fn(async () => stream);
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
    expect(await openCamera()).toBe(stream);
    expect(getUserMedia).toHaveBeenCalledWith({
      audio: false,
      video: { facingMode: { ideal: 'environment' } },
    });
    const tracks = stream.getTracks();
    const s = { getTracks: () => tracks } as unknown as MediaStream;
    stopCamera(s);
    for (const track of tracks) expect(track.stop).toHaveBeenCalledOnce();
  });
});
