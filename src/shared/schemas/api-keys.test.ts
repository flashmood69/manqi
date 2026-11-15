import { expect, test } from 'vitest';
import { apiKeyListQuerySchema, createApiKeySchema } from './api-keys.ts';

const OP_ID = '019a8c7e-0000-7000-8000-0000000000e1';
const SITE = '019a8c7e-0000-7000-8000-00000000000a';

test('create: a name and at least one site (A-23); duplicates removed', () => {
  expect(
    createApiKeySchema.parse({ op_id: OP_ID, name: ' Gateway ', site_ids: [SITE, SITE] }),
  ).toEqual({
    op_id: OP_ID,
    name: 'Gateway',
    site_ids: [SITE],
  });
  for (const bad of [
    { op_id: OP_ID, name: 'Gateway', site_ids: [] },
    { op_id: OP_ID, name: '', site_ids: [SITE] },
    { op_id: OP_ID, name: 'Gateway', site_ids: ['x'] },
    { name: 'Gateway', site_ids: [SITE] },
  ]) {
    expect(createApiKeySchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  }
});

test('list: active keys unless include_revoked=true', () => {
  expect(apiKeyListQuerySchema.parse({})).toEqual({ include_revoked: false });
  expect(apiKeyListQuerySchema.parse({ include_revoked: 'true' })).toEqual({
    include_revoked: true,
  });
  expect(apiKeyListQuerySchema.safeParse({ include_revoked: 'yes' }).success).toBe(false);
});
