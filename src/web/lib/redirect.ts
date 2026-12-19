// Where to go after signing in: safeNext() is shared with the server's SSO callback.

export { safeNext } from '../../shared/redirect.ts';

/** The sign-in page, remembering `path` (pathname + search + hash) to return to. */
export function loginPath(path: string): string {
  return path === '/' ? '/login' : `/login?next=${encodeURIComponent(path)}`;
}
