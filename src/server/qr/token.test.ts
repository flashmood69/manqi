import { createHmac } from 'node:crypto';
import { describe, expect, test } from 'vitest';
import { LABEL_TOKEN_LENGTH, labelToken, labelUrl, verifyLabelToken } from './token.ts';

const SECRET = Buffer.alloc(32, 7);
const ASSET = '019a8c7e-0000-7000-8000-0000000000a1';
const OTHER = '019a8c7e-0000-7000-8000-0000000000a2';

describe('labelToken (DECISIONS B-28)', () => {
  test('the first 16 characters of base64url(HMAC-SHA256(secret, asset id))', () => {
    const expected = createHmac('sha256', SECRET).update(ASSET).digest('base64url').slice(0, 16);
    expect(labelToken(SECRET, ASSET)).toBe(expected);
    expect(labelToken(SECRET, ASSET)).toMatch(/^[A-Za-z0-9_-]{16}$/);
    expect(LABEL_TOKEN_LENGTH).toBe(16);
  });

  test('depends on the asset and on the secret', () => {
    expect(labelToken(SECRET, OTHER)).not.toBe(labelToken(SECRET, ASSET));
    expect(labelToken(Buffer.alloc(32, 8), ASSET)).not.toBe(labelToken(SECRET, ASSET));
  });
});

describe('verifyLabelToken', () => {
  test('accepts the token of that asset only', () => {
    const token = labelToken(SECRET, ASSET);
    expect(verifyLabelToken(SECRET, ASSET, token)).toBe(true);
    expect(verifyLabelToken(SECRET, OTHER, token)).toBe(false);
    expect(verifyLabelToken(Buffer.alloc(32, 8), ASSET, token)).toBe(false);
  });

  test('rejects missing, malformed and tampered tokens', () => {
    const token = labelToken(SECRET, ASSET);
    const flipped = `${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}`;
    // 16 characters but more than 16 bytes must not reach timingSafeEqual (it would throw).
    const wide = 'é'.repeat(16);
    for (const bad of [
      undefined,
      null,
      '',
      token.slice(0, 15),
      `${token}x`,
      flipped,
      wide,
      42,
      [token],
    ]) {
      expect(verifyLabelToken(SECRET, ASSET, bad), String(bad)).toBe(false);
    }
  });
});

describe('labelUrl', () => {
  test('portal URL, /a/<CODE>, ?k=<token>; trailing slashes and special characters handled', () => {
    expect(labelUrl('https://report.example.test', 'P-101', 'abcdEFGH_-123456')).toBe(
      'https://report.example.test/a/P-101?k=abcdEFGH_-123456',
    );
    expect(labelUrl('https://example.test/manqi/', 'HALL_1', 'x')).toBe(
      'https://example.test/manqi/a/HALL_1?k=x',
    );
  });
});
