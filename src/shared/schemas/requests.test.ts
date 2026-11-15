import { describe, expect, test } from 'vitest';
import {
  convertRequestSchema,
  createRequestSchema,
  requestNumber,
  setRouteSchema,
  titleFromDescription,
} from './requests.ts';

const ID = '019a8c7e-0000-7000-8000-000000000001';

test('requestNumber pads to six digits', () => {
  expect(requestNumber(42)).toBe('RQ-000042');
  expect(requestNumber(1234567)).toBe('RQ-1234567');
});

describe('titleFromDescription', () => {
  test('takes the first non-blank line', () => {
    expect(titleFromDescription('\n  \r\n  Pump leaking  \nat the shaft')).toBe('Pump leaking');
  });

  test('keeps 80 characters, shortens longer lines with an ellipsis', () => {
    expect(titleFromDescription('a'.repeat(80))).toBe('a'.repeat(80));
    const long = `${'word '.repeat(15)}tail of the line`;
    const title = titleFromDescription(long);
    expect(title.length).toBeLessThanOrEqual(80);
    expect(title.endsWith('…')).toBe(true);
    expect(title).not.toContain(' …');
  });

  test('an empty description gives an empty title', () => {
    expect(titleFromDescription('  \n ')).toBe('');
  });
});

describe('request schemas', () => {
  test('create: defaults and the 2,000-character limit', () => {
    expect(createRequestSchema.parse({ op_id: ID, site_id: ID, description: ' Leak ' })).toEqual({
      op_id: ID,
      site_id: ID,
      asset_id: null,
      category_id: null,
      description: 'Leak',
    });
    const long = { op_id: ID, site_id: ID, description: 'x'.repeat(2001) };
    expect(createRequestSchema.safeParse(long).success).toBe(false);
  });

  test('convert: priority defaults to medium, title optional', () => {
    expect(convertRequestSchema.parse({ op_id: ID })).toEqual({ op_id: ID, priority: 'medium' });
  });
});

describe('setRouteSchema', () => {
  test('a user may be listed once; an empty list clears the routing', () => {
    expect(setRouteSchema.safeParse({ user_ids: [ID, ID] }).success).toBe(false);
    expect(setRouteSchema.parse({ user_ids: [] })).toEqual({ user_ids: [] });
  });
});
