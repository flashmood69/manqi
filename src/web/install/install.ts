// Installing ManQI as an app (PRD MOB-01, DECISIONS B-76). Chromium browsers (Android, desktop
// Chrome and Edge) fire `beforeinstallprompt` when the app can be installed; the event is kept
// so a click on "Install app" can show the browser's own prompt. iPhone and iPad have no such
// event: there the user adds ManQI to the home screen from the Share menu, which is also what
// Web Push on iOS needs (B-68). Other browsers get no guidance.

import { useSyncExternalStore } from 'react';

/** The part of Chromium's BeforeInstallPromptEvent used here (not in the DOM types). */
export type InstallPromptEvent = Event & {
  prompt: () => Promise<unknown>;
};

export type InstallMode = 'installed' | 'prompt' | 'ios' | 'none';

export function installMode(input: {
  standalone: boolean;
  hasPrompt: boolean;
  ios: boolean;
}): InstallMode {
  if (input.standalone) return 'installed';
  if (input.hasPrompt) return 'prompt';
  return input.ios ? 'ios' : 'none';
}

/** iPhone, iPod or iPad (iPadOS reports itself as a Mac with a touch screen). */
export function isIos(nav: {
  userAgent: string;
  platform: string;
  maxTouchPoints: number;
}): boolean {
  return (
    /iPhone|iPad|iPod/.test(nav.userAgent) ||
    (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1)
  );
}

/** Opened from the home screen or as an installed app window. */
function isStandalone(): boolean {
  const nav = navigator as Navigator & { standalone?: boolean };
  return (
    window.matchMedia?.('(display-mode: standalone)').matches === true || nav.standalone === true
  );
}

let deferred: InstallPromptEvent | null = null;
let installed = false;
const listeners = new Set<() => void>();

function changed(): void {
  for (const listener of listeners) listener();
}

/** Call once at start-up, before the browser fires the event. */
export function listenForInstallPrompt(): void {
  window.addEventListener('beforeinstallprompt', (event) => {
    // Keep the browser's own mini-infobar away; the app shell offers the button instead.
    event.preventDefault();
    deferred = event as InstallPromptEvent;
    changed();
  });
  window.addEventListener('appinstalled', () => {
    deferred = null;
    installed = true;
    changed();
  });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function snapshot(): InstallMode {
  return installMode({
    standalone: installed || isStandalone(),
    hasPrompt: deferred !== null,
    ios: isIos(navigator),
  });
}

export function useInstallMode(): InstallMode {
  return useSyncExternalStore(subscribe, snapshot);
}

/** Shows the browser's install prompt (from a click). The event can be used only once. */
export async function promptInstall(): Promise<void> {
  const event = deferred;
  if (!event) return;
  deferred = null;
  changed();
  await event.prompt();
}

/** Forgets the kept event (tests). */
export function resetInstallPrompt(): void {
  deferred = null;
  installed = false;
  listeners.clear();
}
