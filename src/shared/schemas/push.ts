// Web Push settings and subscriptions (ARCHITECTURE §13, DECISIONS B-11, B-68).

import { z } from 'zod';
import { NOTIFICATION_KINDS } from './notifications.ts';

/**
 * Push services of the browsers ManQI supports. The server sends requests to a subscription's
 * endpoint, so endpoints elsewhere are refused: otherwise any signed-in user could make the
 * server call addresses on its own network (server-side request forgery).
 */
export const PUSH_SERVICE_HOSTS = [
  // Chrome, Android, Samsung Internet, Opera, Brave
  'fcm.googleapis.com',
  // Firefox
  'push.services.mozilla.com',
  // Safari on macOS, iOS and iPadOS
  'push.apple.com',
  // Edge
  'notify.windows.com',
] as const;

/** An https URL on a known push service (the host or a subdomain), on the default port. */
export function isPushEndpoint(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.port !== '' || url.username || url.password) return false;
  return PUSH_SERVICE_HOSTS.some(
    (host) => url.hostname === host || url.hostname.endsWith(`.${host}`),
  );
}

const endpointSchema = z
  .string()
  .max(2048)
  .refine(isPushEndpoint, 'must be the address of a known push service');

/** base64url, as browsers give the subscription keys. */
const keySchema = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[A-Za-z0-9_-]+$/, 'must be base64url');

/** `PUT /push/subscription`: what `PushSubscription.toJSON()` gives (expiration ignored). */
export const pushSubscriptionSchema = z.object({
  endpoint: endpointSchema,
  keys: z.object({ p256dh: keySchema, auth: keySchema }),
});
export type PushSubscriptionInput = z.infer<typeof pushSubscriptionSchema>;

/** `POST /push/unsubscribe`. */
export const pushUnsubscribeSchema = z.object({ endpoint: z.string().max(2048) });

/** `PUT /push/mutes`: the full list of kinds the user does not want pushed. */
export const pushMutesSchema = z.object({
  muted_kinds: z
    .array(z.enum(NOTIFICATION_KINDS))
    .max(NOTIFICATION_KINDS.length)
    .refine((kinds) => new Set(kinds).size === kinds.length, 'must not repeat a kind'),
});

/** `GET /push`. */
export type PushSettings = {
  /** False when the server has no push contact (MANQI_PUSH_CONTACT); the bell still works. */
  enabled: boolean;
  /** The VAPID public key (base64url), the browser's `applicationServerKey`. */
  public_key: string;
  muted_kinds: (typeof NOTIFICATION_KINDS)[number][];
};

/** What the service worker receives in a push message. */
export type PushMessage = {
  /** The notification id: a newer message with the same tag replaces the shown one. */
  tag: string;
  title: string;
  body: string;
  /** The page to open, a path of the SPA. */
  url: string;
};
