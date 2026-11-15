import { describe, expect, test } from 'vitest';
import { portalRequestSchema, statusTokenParamsSchema } from './portal.ts';

const ID = '019a8c7e-0000-7000-8000-000000000001';
const base = { op_id: ID, reporter_name: 'Pat', description: 'Leak' };

describe('portalRequestSchema', () => {
  test('a label or a site, not both and not neither', () => {
    expect(portalRequestSchema.safeParse({ ...base, site_id: ID }).success).toBe(true);
    expect(
      portalRequestSchema.safeParse({ ...base, label: { asset_id: ID, k: 'x' } }).success,
    ).toBe(true);
    expect(portalRequestSchema.safeParse(base).success).toBe(false);
    const both = { ...base, site_id: ID, label: { asset_id: ID, k: 'x' } };
    expect(portalRequestSchema.safeParse(both).success).toBe(false);
  });

  test('defaults; an empty contact becomes null; the honeypot defaults to empty', () => {
    expect(portalRequestSchema.parse({ ...base, site_id: ID, reporter_contact: ' ' })).toEqual({
      ...base,
      site_id: ID,
      asset_id: null,
      category_id: null,
      reporter_contact: null,
      website: '',
    });
    const withContact = portalRequestSchema.parse({
      ...base,
      site_id: ID,
      reporter_contact: ' 42 ',
    });
    expect(withContact.reporter_contact).toBe('42');
  });
});

test('status tokens are 22 base64url characters', () => {
  expect(statusTokenParamsSchema.safeParse({ token: 'abcdefghijklmnopqrstu_' }).success).toBe(true);
  expect(statusTokenParamsSchema.safeParse({ token: 'short' }).success).toBe(false);
  expect(statusTokenParamsSchema.safeParse({ token: 'abcdefghijklmnopqrstu+' }).success).toBe(
    false,
  );
});
