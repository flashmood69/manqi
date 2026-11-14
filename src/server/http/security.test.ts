import { expect, test } from 'vitest';
import { securityHeaders } from './security.ts';

test('strict headers without HSTS when ManQI does not terminate TLS', () => {
  expect(securityHeaders({ hsts: false })).toEqual({
    'content-security-policy':
      "default-src 'self'; style-src 'self' 'unsafe-inline'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'",
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'same-origin',
  });
});

test('adds HSTS when built-in TLS is on', () => {
  expect(securityHeaders({ hsts: true })['strict-transport-security']).toBe('max-age=31536000');
});
