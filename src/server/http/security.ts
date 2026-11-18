// Security headers on every response (ARCHITECTURE §9).

export function securityHeaders(options: { hsts: boolean }): Record<string, string> {
  const headers: Record<string, string> = {
    // Inline styles are allowed because Radix/shadcn overlays inject a <style> element to lock
    // page scrolling (DECISIONS A-22). Scripts stay 'self' only; 'wasm-unsafe-eval' lets the QR
    // scanner compile its WebAssembly decoder (B-78) and allows no eval() or inline script.
    // img-src blob: shows a photo's preview from memory before it is uploaded (B-79).
    'content-security-policy':
      "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; img-src 'self' blob:; style-src 'self' 'unsafe-inline'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'",
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'same-origin',
  };
  // Only when ManQI itself terminates TLS; behind a reverse proxy, the proxy sets HSTS.
  if (options.hsts) headers['strict-transport-security'] = 'max-age=31536000';
  return headers;
}

/**
 * CSRF check for a mutating /api request (ARCHITECTURE §9): the browser's Origin must be the
 * server itself (the Host the request was sent to, which also covers the Vite dev proxy) or the
 * public URL; the portal URL's origin is accepted for the request portal API only
 * (`/api/v1/public/*`, DECISIONS B-27). Requests without an Origin come from non-browser
 * clients and are allowed unless they carry a session cookie, which only a browser would send.
 */
/** Every API route an unauthenticated reporter needs is under this prefix (B-27). */
export const PORTAL_API_PREFIX = '/api/v1/public/';

export function isAllowedOrigin(input: {
  origin: string | undefined;
  host: string | undefined;
  publicOrigin: string;
  portalOrigin: string;
  /** The request URL (path and query). */
  path: string;
  hasSessionCookie: boolean;
}): boolean {
  const { origin, host, publicOrigin, portalOrigin, path, hasSessionCookie } = input;
  if (origin === undefined) return !hasSessionCookie;
  if (origin === publicOrigin) return true;
  if (origin === portalOrigin && path.startsWith(PORTAL_API_PREFIX)) return true;
  if (!URL.canParse(origin)) return false;
  const url = new URL(origin);
  return (url.protocol === 'http:' || url.protocol === 'https:') && url.host === host;
}
