import { expect, test } from 'vitest';
import { generatePassword } from './password.ts';

test('16 characters without look-alike characters', () => {
  for (let i = 0; i < 50; i += 1) {
    const password = generatePassword();
    expect(password).toMatch(/^[a-km-zA-HJ-NP-Z2-9]{16}$/);
  }
});

test('passwords differ', () => {
  expect(new Set(Array.from({ length: 20 }, () => generatePassword())).size).toBe(20);
});

test('bytes that would bias the result are skipped', () => {
  // First all bytes are 255 (rejected: 256 % 57 leaves 28 biased values), then all 0 ('a').
  let call = 0;
  const password = generatePassword(4, (bytes) => {
    bytes.fill(call === 0 ? 255 : 0);
    call += 1;
  });
  expect(password).toBe('aaaa');
  expect(call).toBe(2);
});
