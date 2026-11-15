// Signed QR labels (DECISIONS B-28): the label URL carries a short HMAC of the asset id, so a
// public submission can prove the reporter scanned the label. Computed, never stored. Pure apart
// from node:crypto (which is why it lives in server code: src/shared may not use Node APIs).

import { createHmac, timingSafeEqual } from 'node:crypto';

/** 16 base64url characters = 96 bits. */
export const LABEL_TOKEN_LENGTH = 16;

/** The token of `assetId`: base64url(HMAC-SHA256(secret, asset id)), first 16 characters. */
export function labelToken(secret: Buffer, assetId: string): string {
  return createHmac('sha256', secret)
    .update(assetId)
    .digest('base64url')
    .slice(0, LABEL_TOKEN_LENGTH);
}

/** Whether `token` (from `?k=`) is the label token of `assetId`; constant-time comparison. */
export function verifyLabelToken(secret: Buffer, assetId: string, token: unknown): boolean {
  if (typeof token !== 'string' || token.length !== LABEL_TOKEN_LENGTH) return false;
  const expected = Buffer.from(labelToken(secret, assetId));
  const given = Buffer.from(token);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** The URL printed in the QR code: `${portalUrl}/a/<CODE>?k=<token>`. */
export function labelUrl(portalUrl: string, code: string, token: string): string {
  return `${portalUrl.replace(/\/+$/, '')}/a/${encodeURIComponent(code)}?k=${token}`;
}
