import { expect, test } from 'vitest';
import { loginRequestSchema, sessionResponseSchema } from './auth.ts';

test('login: email is trimmed and lower-cased; the password is kept as typed', () => {
  expect(
    loginRequestSchema.parse({ email: '  Ada@Example.TEST ', password: ' pass word ' }),
  ).toEqual({ email: 'ada@example.test', password: ' pass word ' });
});

test('login: rejects a non-email, an empty and an oversized password', () => {
  const bad = [
    { email: 'ada', password: 'x' },
    { email: 'ada@example.test', password: '' },
    { email: 'ada@example.test', password: 'x'.repeat(1025) },
    { email: 'ada@example.test' },
  ];
  for (const body of bad) expect(loginRequestSchema.safeParse(body).success).toBe(false);
});

test('session response: a known role and uuid site ids', () => {
  const user = {
    id: '019a8c7e-0000-7000-8000-0000000000e1',
    email: 'ada@example.test',
    name: 'Ada',
    role: 'manager',
    site_ids: ['019a8c7e-0000-7000-8000-00000000000a'],
    is_password_temporary: false,
  };
  expect(sessionResponseSchema.parse({ user })).toEqual({ user });
  expect(sessionResponseSchema.safeParse({ user: { ...user, role: 'owner' } }).success).toBe(false);
});
