// The part of web-push 4 (MPL-2.0, used unmodified; no bundled types) that ManQI uses:
// VAPID key generation and sending one encrypted push message.

declare module 'web-push' {
  export type PushSubscription = {
    endpoint: string;
    keys: { p256dh: string; auth: string };
  };
  export type RequestOptions = {
    vapidDetails: { subject: string; publicKey: string; privateKey: string };
    /** Seconds the push service keeps an undelivered message. */
    TTL?: number;
    urgency?: 'very-low' | 'low' | 'normal' | 'high';
    /** Milliseconds before the request to the push service is abandoned. */
    timeout?: number;
  };
  export type SendResult = { statusCode: number; body: string; headers: Record<string, string> };
  export class WebPushError extends Error {
    statusCode: number;
    body: string;
    endpoint: string;
  }
  export function generateVAPIDKeys(): { publicKey: string; privateKey: string };
  export function sendNotification(
    subscription: PushSubscription,
    payload: string,
    options: RequestOptions,
  ): Promise<SendResult>;
}
