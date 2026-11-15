// Account rules that keep an installation administrable (DECISIONS B-22). Pure: the caller
// loads the counts inside its transaction and passes them in.

import type { UserRole } from './permissions.ts';

export type AccountState = { role: UserRole; disabled: boolean };

export type AccountChange = {
  /** The admin making the change. */
  actorId: string;
  /** The account being changed. */
  targetId: string;
  before: AccountState;
  after: AccountState;
  /** Enabled admins before the change (the target included, if it is one). */
  enabledAdminCount: number;
};

/**
 * Why the change is refused, or null when it is allowed:
 * - `SELF`: an admin may not disable their own account or change their own role;
 * - `LAST_ADMIN`: the change would leave no enabled admin.
 */
export function checkAccountChange(change: AccountChange): 'SELF' | 'LAST_ADMIN' | null {
  const { before, after } = change;
  if (
    change.actorId === change.targetId &&
    (after.disabled !== before.disabled || after.role !== before.role)
  ) {
    return 'SELF';
  }
  const wasEnabledAdmin = before.role === 'admin' && !before.disabled;
  const isEnabledAdmin = after.role === 'admin' && !after.disabled;
  if (wasEnabledAdmin && !isEnabledAdmin && change.enabledAdminCount <= 1) return 'LAST_ADMIN';
  return null;
}
