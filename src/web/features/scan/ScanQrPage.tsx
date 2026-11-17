// /scan: the in-app QR scanner (PRD MOB-04, DECISIONS B-20, B-27, B-78). The rear camera starts
// when the page opens and is read about five times a second; the first ManQI label goes to
// /a/<CODE>, whose resolver decides what the user may see (B-29, B-36). A foreign QR code is
// named as such and scanning goes on. When the camera cannot be used (not allowed, none, busy,
// not supported) the page says why; typing the code always works.

import { type FormEvent, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { t } from '../../../shared/i18n/index.ts';
import { Button } from '../../components/ui/button.tsx';
import { Input, Label } from '../../components/ui/input.tsx';
import {
  type CameraProblem,
  cameraProblem,
  cameraSupported,
  openCamera,
  stopCamera,
} from './camera.ts';
import { createQrDetector } from './detector.ts';
import { assetCodeFromScan } from './parse.ts';

/** Time between two reads of the camera picture. */
const SCAN_INTERVAL_MS = 200;

const PROBLEM_TEXT = {
  unsupported: 'scan.problem.unsupported',
  denied: 'scan.problem.denied',
  no_camera: 'scan.problem.no_camera',
  busy: 'scan.problem.busy',
  failed: 'scan.problem.failed',
} as const satisfies Record<CameraProblem, string>;

type State =
  | { kind: 'starting' }
  | { kind: 'scanning' }
  | { kind: 'problem'; problem: CameraProblem };

export function ScanQrPage() {
  const navigate = useNavigate();
  const videoRef = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<State>({ kind: 'starting' });
  const [foreign, setForeign] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [typed, setTyped] = useState('');
  const [typedError, setTypedError] = useState(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` restarts the camera.
  useEffect(() => {
    let stopped = false;
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      stopped = true;
      clearTimeout(timer);
      if (stream) stopCamera(stream);
    };

    async function start() {
      if (!cameraSupported()) {
        setState({ kind: 'problem', problem: 'unsupported' });
        return;
      }
      try {
        stream = await openCamera();
        if (stopped) {
          stopCamera(stream);
          return;
        }
        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        await video.play();
        const detector = await createQrDetector();
        if (stopped) return;
        setState({ kind: 'scanning' });
        const tick = async () => {
          if (stopped) return;
          try {
            const found = await detector.detect(video);
            for (const result of found) {
              const code = assetCodeFromScan(result.rawValue);
              if (code) {
                stop();
                navigate(`/a/${encodeURIComponent(code)}`);
                return;
              }
            }
            if (found.length > 0) setForeign(true);
          } catch {
            // A frame that cannot be read (e.g. the video is not ready yet): try the next one.
          }
          if (!stopped) timer = setTimeout(tick, SCAN_INTERVAL_MS);
        };
        void tick();
      } catch (err) {
        if (stream) stopCamera(stream);
        if (!stopped) setState({ kind: 'problem', problem: cameraProblem(err) });
      }
    }

    setState({ kind: 'starting' });
    void start();
    return stop;
  }, [attempt, navigate]);

  function openTyped(event: FormEvent) {
    event.preventDefault();
    const code = assetCodeFromScan(typed);
    if (code) navigate(`/a/${encodeURIComponent(code)}`);
    else setTypedError(true);
  }

  const problem = state.kind === 'problem' ? state.problem : null;

  return (
    <section className="mx-auto max-w-xl p-4">
      <h1 className="text-2xl font-semibold">{t('nav.scan')}</h1>

      {problem === null ? (
        <>
          <p className="mt-1 text-muted-foreground">
            {state.kind === 'starting' ? t('scan.starting') : t('scan.hint')}
          </p>
          <div className="relative mt-3 aspect-square w-full overflow-hidden rounded-lg bg-black">
            <video
              ref={videoRef}
              muted
              playsInline
              aria-label={t('scan.camera_view')}
              className="size-full object-cover"
            />
            {/* The frame to aim at; decoration only. */}
            <div
              aria-hidden
              className="pointer-events-none absolute inset-[15%] rounded-lg border-4 border-white/80"
            />
          </div>
          <p role="status" className="mt-2 min-h-6 text-sm">
            {foreign ? t('scan.foreign') : ''}
          </p>
        </>
      ) : (
        <div role="alert" className="mt-3 rounded-lg border p-4">
          <p>{t(PROBLEM_TEXT[problem])}</p>
          {problem !== 'unsupported' && (
            <Button
              variant="outline"
              className="mt-3 h-12"
              onClick={() => setAttempt((n) => n + 1)}
            >
              {t('scan.try_again')}
            </Button>
          )}
        </div>
      )}

      <form className="mt-6 grid gap-2" onSubmit={openTyped} noValidate>
        <h2 className="text-lg font-semibold">{t('scan.manual_title')}</h2>
        <Label htmlFor="scan-code">{t('scan.manual_label')}</Label>
        <div className="flex gap-2">
          <Input
            id="scan-code"
            autoCapitalize="characters"
            autoComplete="off"
            spellCheck={false}
            className="h-12 flex-1 text-base uppercase"
            value={typed}
            aria-invalid={typedError}
            aria-describedby={typedError ? 'scan-code-error' : undefined}
            onChange={(e) => {
              setTyped(e.target.value);
              setTypedError(false);
            }}
          />
          <Button type="submit" className="h-12" disabled={typed.trim() === ''}>
            {t('scan.manual_open')}
          </Button>
        </div>
        {typedError && (
          <p id="scan-code-error" className="text-sm text-destructive">
            {t('scan.manual_invalid')}
          </p>
        )}
      </form>
    </section>
  );
}
