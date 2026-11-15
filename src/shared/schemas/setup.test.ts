import { expect, test } from 'vitest';
import { passwordSchema } from './auth.ts';
import { setupRequestSchema, setupStatusSchema } from './setup.ts';

const OP_ID = '019a8c7e-0000-7000-8000-0000000000e1';

test('new passwords need 12 to 1024 characters, with no composition rules', () => {
  expect(passwordSchema.safeParse('a'.repeat(11)).success).toBe(false);
  expect(passwordSchema.safeParse('a'.repeat(12)).success).toBe(true);
  expect(passwordSchema.safeParse('a'.repeat(1024)).success).toBe(true);
  expect(passwordSchema.safeParse('a'.repeat(1025)).success).toBe(false);
});

test('setup request: trims token and name, normalizes the email', () => {
  expect(
    setupRequestSchema.parse({
      op_id: OP_ID,
      setup_token: ' tok ',
      name: '  Ada  ',
      email: 'Ada@Example.TEST',
      password: 'twelve-chars',
    }),
  ).toEqual({
    op_id: OP_ID,
    setup_token: 'tok',
    name: 'Ada',
    email: 'ada@example.test',
    password: 'twelve-chars',
  });
});

test('setup request: every field is required', () => {
  const result = setupRequestSchema.safeParse({ setup_token: ' ', name: ' ' });
  expect(result.success).toBe(false);
  const paths = result.error?.issues.map((i) => i.path.join('.')).sort();
  expect(paths).toEqual(['email', 'name', 'op_id', 'password', 'setup_token']);
});

test('setup status', () => {
  expect(setupStatusSchema.parse({ needed: true })).toEqual({ needed: true });
});
