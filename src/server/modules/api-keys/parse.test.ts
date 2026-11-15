import { expect, test } from 'vitest';
import { parseApiKey } from './service.ts';

/** 43 base64url characters, including - and _. */
const SECRET = `${'A'.repeat(21)}-_${'z'.repeat(20)}`;

test('a well-formed key gives its prefix', () => {
  expect(parseApiKey(`mq_ab12cd34_${SECRET}`)).toEqual({ prefix: 'ab12cd34' });
});

test('anything else is not a key', () => {
  for (const bad of [
    '',
    `ab12cd34_${SECRET}`,
    `mq_AB12CD34_${SECRET}`,
    `mq_ab12cd3_${SECRET}`,
    `mq_ab12cd34_${SECRET}x`,
    `mq_ab12cd34_${SECRET.slice(1)}`,
    `mq_ab12cd34_${SECRET.slice(1)}=`,
    ` mq_ab12cd34_${SECRET}`,
  ]) {
    expect(parseApiKey(bad), bad).toBeNull();
  }
});
