import { expect, test } from 'vitest';
import {
  changePasswordSchema,
  createUserSchema,
  temporaryPasswordSchema,
  updateUserSchema,
  userListQuerySchema,
} from './users.ts';

const OP_ID = '019a8c7e-0000-7000-8000-0000000000e1';
const SITE = '019a8c7e-0000-7000-8000-00000000000a';

test('list query: active users by default; filters validated', () => {
  expect(userListQuerySchema.parse({})).toEqual({ status: 'active', limit: 100, offset: 0 });
  expect(
    userListQuerySchema.parse({ q: ' ada ', role: 'admin', status: 'all', site_id: SITE }),
  ).toMatchObject({
    q: 'ada',
    role: 'admin',
    status: 'all',
    site_id: SITE,
  });
  for (const bad of [{ role: 'owner' }, { status: 'gone' }, { site_id: 'x' }, { limit: '501' }]) {
    expect(userListQuerySchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  }
});

test('create: normalized email, unique sites, temporary password of 12+ characters', () => {
  expect(
    createUserSchema.parse({
      op_id: OP_ID,
      email: ' Tess@Example.TEST ',
      name: ' Tess ',
      role: 'technician',
      site_ids: [SITE, SITE],
      temporary_password: 'twelve-chars',
    }),
  ).toEqual({
    op_id: OP_ID,
    email: 'tess@example.test',
    name: 'Tess',
    role: 'technician',
    site_ids: [SITE],
    temporary_password: 'twelve-chars',
  });
  expect(
    createUserSchema.safeParse({
      op_id: OP_ID,
      email: 'a@example.test',
      name: 'A',
      role: 'manager',
      temporary_password: 'short',
    }).success,
  ).toBe(false);
  // site_ids defaults to none.
  expect(
    createUserSchema.parse({
      op_id: OP_ID,
      email: 'a@example.test',
      name: 'A',
      role: 'admin',
      temporary_password: 'twelve-chars',
    }).site_ids,
  ).toEqual([]);
});

test('update: version plus at least one known field; no password here', () => {
  expect(updateUserSchema.safeParse({ version: 1, role: 'manager' }).success).toBe(true);
  expect(updateUserSchema.safeParse({ version: 1, site_ids: [] }).success).toBe(true);
  expect(updateUserSchema.safeParse({ version: 1 }).success).toBe(false);
  expect(updateUserSchema.safeParse({ version: 1, password: 'x' }).success).toBe(false);
});

test('passwords: temporary 12+; a change must differ from the current one', () => {
  expect(temporaryPasswordSchema.safeParse({ password: 'twelve-chars' }).success).toBe(true);
  expect(temporaryPasswordSchema.safeParse({ password: 'short' }).success).toBe(false);
  expect(
    changePasswordSchema.safeParse({ current_password: 'old', new_password: 'new-password-1' })
      .success,
  ).toBe(true);
  const same = changePasswordSchema.safeParse({
    current_password: 'same-password-1',
    new_password: 'same-password-1',
  });
  expect(same.success).toBe(false);
  expect(same.error?.issues[0]?.path).toEqual(['new_password']);
});
