// Where to go after signing in. `next` comes from the URL, which anyone can craft, so only
// same-site paths are followed (no open redirect to another site). Shared by the login page and
// the SSO callback (DECISIONS B-103).

/** `next` when it is a path on this site (and not the login page); `/` otherwise. */
export function safeNext(next: string | null | undefined): string {
  if (!next?.startsWith('/')) return '/';
  // `//host` and `/\host` are read by browsers as another site; control characters are
  // stripped by URL parsing and could turn into either.
  const hasControl = [...next].some((c) => c.charCodeAt(0) < 0x20);
  if (next.startsWith('//') || next.startsWith('/\\') || hasControl) return '/';
  if (next === '/login' || next.startsWith('/login?') || next.startsWith('/login#')) return '/';
  return next;
}
