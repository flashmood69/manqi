import { describe, expect, test } from 'vitest';
import { type AccountChange, checkAccountChange } from './users.ts';

const ME = 'admin-1';
const OTHER = 'user-2';

function change(overrides: Partial<AccountChange> = {}): AccountChange {
  return {
    actorId: ME,
    targetId: OTHER,
    before: { role: 'technician', disabled: false },
    after: { role: 'technician', disabled: false },
    enabledAdminCount: 2,
    ...overrides,
  };
}

describe('checkAccountChange (DECISIONS B-22)', () => {
  test('ordinary changes to other users are allowed', () => {
    expect(checkAccountChange(change())).toBeNull();
    expect(checkAccountChange(change({ after: { role: 'manager', disabled: false } }))).toBeNull();
    expect(
      checkAccountChange(change({ after: { role: 'technician', disabled: true } })),
    ).toBeNull();
    // Promoting someone to admin is always fine.
    expect(
      checkAccountChange(
        change({ after: { role: 'admin', disabled: false }, enabledAdminCount: 1 }),
      ),
    ).toBeNull();
  });

  test('an admin cannot disable themselves or change their own role', () => {
    const self = { targetId: ME, before: { role: 'admin', disabled: false } } as const;
    expect(checkAccountChange(change({ ...self, after: { role: 'admin', disabled: true } }))).toBe(
      'SELF',
    );
    expect(
      checkAccountChange(change({ ...self, after: { role: 'manager', disabled: false } })),
    ).toBe('SELF');
    // Editing one's own name or email (same role, enabled) is fine.
    expect(
      checkAccountChange(change({ ...self, after: { role: 'admin', disabled: false } })),
    ).toBeNull();
  });

  test('the last enabled admin cannot be disabled or demoted', () => {
    const lastAdmin = { before: { role: 'admin', disabled: false }, enabledAdminCount: 1 } as const;
    expect(
      checkAccountChange(change({ ...lastAdmin, after: { role: 'admin', disabled: true } })),
    ).toBe('LAST_ADMIN');
    expect(
      checkAccountChange(change({ ...lastAdmin, after: { role: 'manager', disabled: false } })),
    ).toBe('LAST_ADMIN');
    // With another enabled admin left, both are allowed.
    expect(
      checkAccountChange(
        change({ ...lastAdmin, enabledAdminCount: 2, after: { role: 'admin', disabled: true } }),
      ),
    ).toBeNull();
  });

  test('changes to a disabled admin never remove an enabled admin', () => {
    expect(
      checkAccountChange(
        change({
          before: { role: 'admin', disabled: true },
          after: { role: 'manager', disabled: true },
          enabledAdminCount: 1,
        }),
      ),
    ).toBeNull();
    // Re-enabling a disabled admin adds one.
    expect(
      checkAccountChange(
        change({
          before: { role: 'admin', disabled: true },
          after: { role: 'admin', disabled: false },
          enabledAdminCount: 1,
        }),
      ),
    ).toBeNull();
  });
});
