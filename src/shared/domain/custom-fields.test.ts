import { describe, expect, test } from 'vitest';
import {
  CUSTOM_FIELD_LIMITS,
  customFieldsSchema,
  type FieldDef,
  fieldDefsChange,
  fieldDefsSchema,
} from './custom-fields.ts';

const SERIAL: FieldDef = { key: 'serial_no', label: 'Serial number', type: 'text', required: true };
const POWER: FieldDef = { key: 'power_kw', label: 'Power (kW)', type: 'number', required: false };
const BOUGHT: FieldDef = { key: 'purchased_on', label: 'Purchased', type: 'date', required: false };
const MAKER: FieldDef = {
  key: 'maker',
  label: 'Manufacturer',
  type: 'select',
  required: false,
  options: ['ACME', 'Globex'],
};
const DEFS = [SERIAL, POWER, BOUGHT, MAKER];

function issues(result: { success: boolean; error?: { issues: { path: PropertyKey[] }[] } }) {
  return (result.error?.issues ?? []).map((i) => i.path.join('.'));
}

describe('fieldDefsSchema', () => {
  test('accepts the four types; trims; required defaults to false', () => {
    const parsed = fieldDefsSchema.parse([
      { key: ' serial_no ', label: ' Serial number ', type: 'text', required: true },
      { key: 'power_kw', label: 'Power (kW)', type: 'number' },
      { key: 'purchased_on', label: 'Purchased', type: 'date' },
      { key: 'maker', label: 'Manufacturer', type: 'select', options: [' ACME ', 'Globex'] },
    ]);
    expect(parsed).toEqual(DEFS);
    expect(fieldDefsSchema.parse([])).toEqual([]);
  });

  test('keys: lower-case letter first, then a–z 0–9 _, at most 32', () => {
    const ok = ['a', 'a1_b', `a${'b'.repeat(31)}`];
    for (const key of ok) {
      expect(fieldDefsSchema.safeParse([{ ...POWER, key }]).success, key).toBe(true);
    }
    for (const key of ['', '1a', '_a', 'A', 'a-b', 'a b', 'cf.a', `a${'b'.repeat(32)}`]) {
      expect(fieldDefsSchema.safeParse([{ ...POWER, key }]).success, key).toBe(false);
    }
  });

  test('labels are required and limited', () => {
    expect(issues(fieldDefsSchema.safeParse([{ ...POWER, label: ' ' }]))).toEqual(['0.label']);
    const long = 'x'.repeat(CUSTOM_FIELD_LIMITS.label + 1);
    expect(issues(fieldDefsSchema.safeParse([{ ...POWER, label: long }]))).toEqual(['0.label']);
  });

  test('unknown types and unknown properties are rejected', () => {
    expect(issues(fieldDefsSchema.safeParse([{ ...POWER, type: 'boolean' }]))).toEqual(['0.type']);
    expect(fieldDefsSchema.safeParse([{ ...POWER, unit: 'kW' }]).success).toBe(false);
  });

  test('keys are unique within a type', () => {
    expect(
      issues(fieldDefsSchema.safeParse([POWER, BOUGHT, { ...SERIAL, key: 'power_kw' }])),
    ).toEqual(['2.key']);
  });

  test('at most 50 fields', () => {
    const many = Array.from({ length: CUSTOM_FIELD_LIMITS.fields + 1 }, (_, i) => ({
      ...POWER,
      key: `f${i}`,
    }));
    expect(fieldDefsSchema.safeParse(many.slice(0, -1)).success).toBe(true);
    expect(fieldDefsSchema.safeParse(many).success).toBe(false);
  });

  test('select needs 1–100 unique, non-empty options; other types take none', () => {
    expect(issues(fieldDefsSchema.safeParse([{ ...MAKER, options: undefined }]))).toEqual([
      '0.options',
    ]);
    expect(issues(fieldDefsSchema.safeParse([{ ...MAKER, options: [] }]))).toEqual(['0.options']);
    expect(issues(fieldDefsSchema.safeParse([{ ...MAKER, options: ['A', ' '] }]))).toEqual([
      '0.options.1',
    ]);
    expect(issues(fieldDefsSchema.safeParse([{ ...MAKER, options: ['A', 'B', 'A '] }]))).toEqual([
      '0.options.2',
    ]);
    const tooLong = 'x'.repeat(CUSTOM_FIELD_LIMITS.option + 1);
    expect(issues(fieldDefsSchema.safeParse([{ ...MAKER, options: [tooLong] }]))).toEqual([
      '0.options.0',
    ]);
    const tooMany = Array.from({ length: CUSTOM_FIELD_LIMITS.options + 1 }, (_, i) => `o${i}`);
    expect(issues(fieldDefsSchema.safeParse([{ ...MAKER, options: tooMany }]))).toEqual([
      '0.options',
    ]);
    expect(issues(fieldDefsSchema.safeParse([{ ...POWER, options: ['A'] }]))).toEqual([
      '0.options',
    ]);
  });
});

describe('customFieldsSchema', () => {
  const schema = customFieldsSchema(DEFS);

  test('valid values of every type; trimmed; empty optional values left out', () => {
    expect(
      schema.parse({
        serial_no: ' SN-1 ',
        power_kw: 7.5,
        purchased_on: '2024-02-29',
        maker: 'Globex',
      }),
    ).toEqual({ serial_no: 'SN-1', power_kw: 7.5, purchased_on: '2024-02-29', maker: 'Globex' });
    expect(
      schema.parse({ serial_no: 'SN-2', power_kw: null, purchased_on: '', maker: ' ' }),
    ).toEqual({
      serial_no: 'SN-2',
    });
    expect(schema.parse({ serial_no: 'SN-3', power_kw: 0 })).toEqual({
      serial_no: 'SN-3',
      power_kw: 0,
    });
  });

  test('required fields need a value', () => {
    for (const value of [undefined, null, '', '   ']) {
      const result = schema.safeParse({ serial_no: value });
      expect(issues(result), String(value)).toEqual(['serial_no']);
      expect(result.error?.issues[0]?.message).toBe('is required');
    }
  });

  test('wrong values are reported by key', () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ serial_no: 12 }, 'serial_no'],
      [{ serial_no: 'x'.repeat(CUSTOM_FIELD_LIMITS.text + 1) }, 'serial_no'],
      [{ power_kw: '7.5' }, 'power_kw'],
      [{ power_kw: Number.NaN }, 'power_kw'],
      [{ purchased_on: '2023-02-29' }, 'purchased_on'],
      [{ purchased_on: '2024-2-1' }, 'purchased_on'],
      [{ purchased_on: '2024-02-01T00:00:00Z' }, 'purchased_on'],
      [{ purchased_on: 20240201 }, 'purchased_on'],
      [{ maker: 'Initech' }, 'maker'],
      [{ maker: 1 }, 'maker'],
    ];
    for (const [values, key] of cases) {
      const result = schema.safeParse({ serial_no: 'SN', ...values });
      expect(issues(result), JSON.stringify(values)).toEqual([key]);
    }
  });

  test('keys the type does not define are rejected', () => {
    const result = schema.safeParse({ serial_no: 'SN', colour: 'red' });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.code).toBe('unrecognized_keys');
  });

  test('a select field without options accepts no value', () => {
    const broken = customFieldsSchema([{ ...MAKER, options: undefined }]);
    expect(broken.parse({})).toEqual({});
    expect(broken.safeParse({ maker: 'ACME' }).success).toBe(false);
  });

  test('a type without fields takes only an empty object', () => {
    const none = customFieldsSchema([]);
    expect(none.parse({})).toEqual({});
    expect(none.safeParse({ a: 1 }).success).toBe(false);
    expect(none.safeParse([]).success).toBe(false);
    expect(none.safeParse(null).success).toBe(false);
  });
});

describe('fieldDefsChange', () => {
  test('no change', () => {
    expect(fieldDefsChange(DEFS, DEFS)).toEqual({
      removed_fields: [],
      retyped_fields: [],
      removed_options: [],
    });
  });

  test('relabeling, reordering, adding fields and options are not reported', () => {
    const after = [
      { ...MAKER, label: 'Make', options: ['Globex', 'ACME', 'Initech'] },
      { ...SERIAL, required: false },
      POWER,
      BOUGHT,
      { key: 'notes', label: 'Notes', type: 'text', required: false } as const,
    ];
    expect(fieldDefsChange(DEFS, after)).toEqual({
      removed_fields: [],
      retyped_fields: [],
      removed_options: [],
    });
  });

  test('removed fields, changed types and removed select options', () => {
    const after: FieldDef[] = [
      { ...SERIAL, type: 'number' },
      { ...MAKER, options: ['ACME'] },
      { ...BOUGHT, type: 'select', options: ['2024'] },
    ];
    expect(fieldDefsChange(DEFS, after)).toEqual({
      removed_fields: ['power_kw'],
      retyped_fields: ['serial_no', 'purchased_on'],
      removed_options: [{ key: 'maker', option: 'Globex' }],
    });
  });
});
