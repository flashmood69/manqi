import { scryptSync } from 'node:crypto';
import { expect, test } from 'vitest';
import { hashPassword, verifyPassword } from './service.ts';

test('a hash records its parameters and verifies only the right password', async () => {
  const hash = await hashPassword('correct horse battery staple');
  expect(hash).toMatch(/^scrypt\$32768\$8\$1\$[A-Za-z0-9+/]{22}==\$[A-Za-z0-9+/]{86}==$/);
  expect(await verifyPassword('correct horse battery staple', hash)).toBe(true);
  expect(await verifyPassword('correct horse battery stapl', hash)).toBe(false);
  expect(await verifyPassword('', hash)).toBe(false);
});

test('the same password gets a new salt every time', async () => {
  const a = await hashPassword('same');
  const b = await hashPassword('same');
  expect(a).not.toBe(b);
  expect(await verifyPassword('same', a)).toBe(true);
  expect(await verifyPassword('same', b)).toBe(true);
});

test('a hash made with other parameters still verifies (parameters are read from the hash)', async () => {
  const salt = Buffer.alloc(16, 7);
  const key = scryptSync('old password', salt, 64, { N: 1024, r: 8, p: 1 });
  const stored = `scrypt$1024$8$1$${salt.toString('base64')}$${key.toString('base64')}`;
  expect(await verifyPassword('old password', stored)).toBe(true);
  expect(await verifyPassword('new password', stored)).toBe(false);
});

test('malformed or unsupported hashes never verify', async () => {
  const good = await hashPassword('pw');
  const parts = good.split('$');
  const malformed = [
    '',
    'test-placeholder-hash',
    good.replace('scrypt$', 'bcrypt$'),
    parts.slice(0, 5).join('$'),
    [...parts.slice(0, 1), 'x', ...parts.slice(2)].join('$'),
    [...parts.slice(0, 1), '3', ...parts.slice(2)].join('$'), // N not a power of two
    [...parts.slice(0, 1), String(2 ** 21), ...parts.slice(2)].join('$'), // N above the limit
    [...parts.slice(0, 5), ''].join('$'), // empty key
  ];
  for (const stored of malformed) {
    expect(await verifyPassword('pw', stored), stored).toBe(false);
  }
});

test('a user without a password never verifies (B-103 point 6)', async () => {
  expect(await verifyPassword('', null)).toBe(false);
  expect(await verifyPassword('anything', null)).toBe(false);
});
