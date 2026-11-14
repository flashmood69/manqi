// Security headers on every response (ARCHITECTURE §9).

export function securityHeaders(options: { hsts: boolean }): Record<string, string> {
  const headers: Record<string, string> = {
    'content-security-policy':
      "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'",
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'same-origin',
  };
  // Only when ManQI itself terminates TLS; behind a reverse proxy, the proxy sets HSTS.
  if (options.hsts) headers['strict-transport-security'] = 'max-age=31536000';
  return headers;
}
