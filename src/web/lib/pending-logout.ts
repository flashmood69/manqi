// A sign-out made without a connection (DECISIONS B-86): the device is wiped at once, but the
// server session can only be ended when the server is reachable again. The flag remembers that,
// and the next start (or the next sign-in on this browser) ends that session first.

const KEY = 'manqi.logout_pending';

function read(): boolean {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

function write(pending: boolean): void {
  try {
    if (pending) localStorage.setItem(KEY, '1');
    else localStorage.removeItem(KEY);
  } catch {
    // Storage blocked: nothing to remember; the session ends by itself (14 days).
  }
}

/** Ends this browser's session on the server; remembers to retry when that is not possible. */
export async function endSession(): Promise<void> {
  try {
    const res = await fetch('/api/v1/auth/logout', { method: 'POST' });
    write(!(res.ok || res.status === 401));
  } catch {
    write(true);
  }
}

/** An earlier offline sign-out still has to end its server session. */
export function isLogoutPending(): boolean {
  return read();
}

/** Ends the session of an earlier offline sign-out, if any; never throws. */
export async function endPendingLogout(): Promise<void> {
  if (read()) await endSession();
}

/** A new sign-in replaces any earlier session: nothing is pending any more. */
export function clearPendingLogout(): void {
  write(false);
}
