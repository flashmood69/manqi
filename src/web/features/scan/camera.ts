// The camera of the in-app scanner (PRD MOB-04, DECISIONS B-78): the rear camera when there is
// one, and what went wrong when it cannot be used, so the page can explain it and offer manual
// entry instead.

export type CameraProblem = 'unsupported' | 'denied' | 'no_camera' | 'busy' | 'failed';

/** Camera access needs a secure context (HTTPS or localhost) and the media devices API. */
export function cameraSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.isSecureContext === true &&
    typeof navigator.mediaDevices?.getUserMedia === 'function'
  );
}

/** Asks for the camera (the browser prompts the first time); the rear one when there is one. */
export function openCamera(): Promise<MediaStream> {
  return navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: { ideal: 'environment' } },
  });
}

export function stopCamera(stream: MediaStream): void {
  for (const track of stream.getTracks()) track.stop();
}

/** Why `getUserMedia` (or starting the scanner) failed, by the DOMException name. */
export function cameraProblem(err: unknown): CameraProblem {
  const name = err instanceof Error || err instanceof DOMException ? err.name : '';
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'denied';
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'no_camera';
    case 'NotReadableError':
    case 'AbortError':
      return 'busy';
    default:
      return 'failed';
  }
}
