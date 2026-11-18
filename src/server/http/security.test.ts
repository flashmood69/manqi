import { describe, expect, test } from 'vitest';
import { isAllowedOrigin, securityHeaders } from './security.ts';

test('strict headers without HSTS when ManQI does not terminate TLS', () => {
  expect(securityHeaders({ hsts: false })).toEqual({
    'content-security-policy':
      "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; img-src 'self' blob:; style-src 'self' 'unsafe-inline'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'",
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'same-origin',
  });
});

test('adds HSTS when built-in TLS is on', () => {
  expect(securityHeaders({ hsts: true })['strict-transport-security']).toBe('max-age=31536000');
});

describe('isAllowedOrigin', () => {
  const base = {
    host: 'localhost:3000',
    publicOrigin: 'https://manqi.example.test',
    portalOrigin: 'https://report.example.test',
    path: '/api/v1/work-orders',
    hasSessionCookie: true,
  };

  test('same origin as the Host header or the public URL', () => {
    expect(isAllowedOrigin({ ...base, origin: 'http://localhost:3000' })).toBe(true);
    expect(isAllowedOrigin({ ...base, origin: 'https://localhost:3000' })).toBe(true);
    expect(isAllowedOrigin({ ...base, origin: 'https://manqi.example.test' })).toBe(true);
  });

  test('other hosts, ports, schemes and opaque origins are refused', () => {
    for (const origin of [
      'https://evil.example',
      'http://localhost:3001',
      'null',
      'file://localhost:3000',
      'https://manqi.example.test.evil.example',
    ]) {
      expect(isAllowedOrigin({ ...base, origin }), origin).toBe(false);
    }
    expect(isAllowedOrigin({ ...base, origin: 'http://localhost:3000', host: undefined })).toBe(
      false,
    );
  });

  test('the portal origin is accepted for the request portal API only (B-27)', () => {
    const portal = { ...base, origin: 'https://report.example.test', hasSessionCookie: false };
    expect(isAllowedOrigin({ ...portal, path: '/api/v1/public/requests' })).toBe(true);
    expect(isAllowedOrigin({ ...portal, path: '/api/v1/work-requests' })).toBe(false);
    expect(isAllowedOrigin({ ...portal, path: '/api/v1/publicity' })).toBe(false);
    expect(isAllowedOrigin({ ...portal, path: '/api/v1/auth/login' })).toBe(false);
  });

  test('no Origin: allowed only without a session cookie', () => {
    expect(isAllowedOrigin({ ...base, origin: undefined })).toBe(false);
    expect(isAllowedOrigin({ ...base, origin: undefined, hasSessionCookie: false })).toBe(true);
  });
});
