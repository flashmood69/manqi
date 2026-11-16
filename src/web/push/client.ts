// Web Push in the browser (DECISIONS B-11, B-68): the service worker registration, this
// device's subscription and the server calls. A subscription belongs to the session that
// registered it on the server; the browser remembers which user turned push on, so after that
// user signs in again (a new session) the subscription is linked again, but never for another
// user of the same device.

import type { PushSubscriptionInput } from '../../shared/schemas/push.ts';
import { api } from '../lib/api.ts';

/** localStorage: id of the user who turned push on in this browser. */
export const OWNER_KEY = 'manqi.push.owner';

export type PushSupport = 'supported' | 'unsupported';

export function pushSupport(): PushSupport {
  return typeof navigator !== 'undefined' &&
    'serviceWorker' in navigator &&
    typeof window !== 'undefined' &&
    'PushManager' in window &&
    'Notification' in window
    ? 'supported'
    : 'unsupported';
}

/** `default` (not asked yet), `granted` or `denied`. */
export function pushPermission(): NotificationPermission {
  return Notification.permission;
}

let registering: Promise<ServiceWorkerRegistration> | null = null;

/** Registers /sw.js once and waits until it is active. */
export function serviceWorker(): Promise<ServiceWorkerRegistration> {
  registering ??= navigator.serviceWorker
    .register('/sw.js', { scope: '/', type: import.meta.env.DEV ? 'module' : 'classic' })
    .then(() => navigator.serviceWorker.ready);
  return registering;
}

/** Forgets the memoized registration (tests). */
export function resetServiceWorker(): void {
  registering = null;
}

export async function currentSubscription(): Promise<PushSubscription | null> {
  return (await serviceWorker()).pushManager.getSubscription();
}

function readOwner(): string | null {
  try {
    return localStorage.getItem(OWNER_KEY);
  } catch {
    return null;
  }
}

function writeOwner(userId: string | null): void {
  try {
    if (userId === null) localStorage.removeItem(OWNER_KEY);
    else localStorage.setItem(OWNER_KEY, userId);
  } catch {
    // Storage blocked: push still works until the session ends.
  }
}

function toInput(subscription: PushSubscription): PushSubscriptionInput {
  const json = subscription.toJSON();
  return {
    endpoint: json.endpoint ?? subscription.endpoint,
    keys: { p256dh: json.keys?.p256dh ?? '', auth: json.keys?.auth ?? '' },
  };
}

/** base64url → bytes, for `applicationServerKey`. */
export function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const base64 = base64url.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '='));
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * Asks for permission (call it from a click), subscribes this browser with the server's key
 * and stores the subscription for the current session. False when permission is not granted.
 */
export async function turnOnPush(publicKey: string, userId: string): Promise<boolean> {
  if ((await Notification.requestPermission()) !== 'granted') return false;
  const registration = await serviceWorker();
  // A subscription made with another key (or by another user) is replaced.
  const old = await registration.pushManager.getSubscription();
  if (old) await old.unsubscribe();
  const subscription = await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: keyBytes(publicKey),
  });
  await api('/push/subscription', { method: 'PUT', body: toInput(subscription) });
  writeOwner(userId);
  return true;
}

/** Ends push on this browser, here and on the server. */
export async function turnOffPush(): Promise<void> {
  const subscription = await currentSubscription();
  writeOwner(null);
  if (!subscription) return;
  const { endpoint } = subscription;
  await subscription.unsubscribe();
  await api('/push/unsubscribe', { method: 'POST', body: { endpoint } });
}

/**
 * After sign-in: links this browser's subscription to the new session, if the same user turned
 * push on here. Never asks for permission. Errors are ignored: the in-app list still works.
 */
export async function relinkPush(userId: string): Promise<void> {
  if (pushSupport() !== 'supported' || pushPermission() !== 'granted') return;
  if (readOwner() !== userId) return;
  try {
    const subscription = await currentSubscription();
    if (subscription) {
      await api('/push/subscription', { method: 'PUT', body: toInput(subscription) });
    }
  } catch {
    // Offline or the server refused it: try again at the next sign-in.
  }
}

/**
 * At sign-out: ends this browser's subscription so the next user of the device never gets the
 * previous user's notifications. The server drops it with the session anyway.
 */
export async function dropPushAtSignOut(): Promise<void> {
  if (pushSupport() !== 'supported') return;
  try {
    writeOwner(null);
    const registration = await navigator.serviceWorker.getRegistration('/');
    const subscription = await registration?.pushManager.getSubscription();
    await subscription?.unsubscribe();
  } catch {
    // Signing out must not fail because of push.
  }
}
