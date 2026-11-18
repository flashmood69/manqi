// Whose data is on this device (ARCHITECTURE §9, §10, DECISIONS B-86). Pure: the caller reads
// the store and passes the time.

/** What the store holds: the user of the stored work package and the unsent changes. */
export type StoredDevice = {
  owner_id: string | null;
  /** When the stored package was pulled (ISO); null when none is stored. */
  pulled_at: string | null;
  /** Changes waiting to be sent, and those the server refused (both still on the device). */
  pending: number;
  rejected: number;
};

/** The longest a session lasts (ARCHITECTURE §9: 14-day sliding expiry). */
export const OFFLINE_START_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

/**
 * What to do when `userId` starts a session on this device:
 * - `keep`: the store is theirs, or holds nothing;
 * - `wipe`: it holds another user's package but nothing unsent — remove it without asking;
 * - `ask`: it holds unsent changes of someone else — the new user must confirm removing them.
 */
export function deviceDecision(stored: StoredDevice, userId: string): 'keep' | 'wipe' | 'ask' {
  const unsent = stored.pending + stored.rejected;
  if (stored.owner_id === userId) return 'keep';
  if (stored.owner_id === null && unsent === 0) return 'keep';
  return unsent === 0 ? 'wipe' : 'ask';
}

/**
 * Whether the outbox may be sent with `userId`'s session: only their own changes (or none).
 * Pushing another user's changes would record them under the wrong name.
 */
export function mayPushFor(stored: StoredDevice, userId: string): boolean {
  return stored.pending + stored.rejected === 0 || stored.owner_id === userId;
}

/**
 * Whether the app may open as the stored user when the server cannot be reached: a package is
 * stored and was pulled within the longest session, so the session it was pulled with may still
 * be valid.
 */
export function offlineStartAllowed(stored: StoredDevice, now: Date): boolean {
  if (stored.owner_id === null || stored.pulled_at === null) return false;
  const age = now.getTime() - Date.parse(stored.pulled_at);
  return age >= 0 && age <= OFFLINE_START_MAX_AGE_MS;
}
