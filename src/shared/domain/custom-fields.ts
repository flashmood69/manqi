// Custom fields of asset types (PRD AST-02, DECISIONS B-32): the definitions an asset type
// carries, the validation of an asset's `custom_fields` built from them, and what an edit of
// the definitions removes. Pure: shared by the server, the browser and the offline client.

import { z } from 'zod';

export const FIELD_TYPES = ['text', 'number', 'date', 'select'] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export const CUSTOM_FIELD_LIMITS = {
  /** Fields per asset type. */
  fields: 50,
  label: 100,
  /** Options of a select field. */
  options: 100,
  option: 100,
  /** Characters of a text value. */
  text: 1000,
} as const;

/** Lower-case and safe in a CSV header (`cf.<key>`) and as a JSON key. */
const KEY_PATTERN = /^[a-z][a-z0-9_]{0,31}$/;

export type FieldDef = {
  key: string;
  label: string;
  type: FieldType;
  required: boolean;
  /** Only for `select`: the allowed values, in display order. */
  options?: string[];
};

const fieldDefSchema = z
  .object({
    key: z
      .string()
      .trim()
      .regex(KEY_PATTERN, 'must be 1–32 lower-case letters, digits or _, starting with a letter'),
    label: z.string().trim().min(1, 'is required').max(CUSTOM_FIELD_LIMITS.label),
    type: z.enum(FIELD_TYPES),
    required: z.boolean().default(false),
    options: z
      .array(z.string().trim().min(1, 'is required').max(CUSTOM_FIELD_LIMITS.option))
      .min(1, 'a select field needs at least one option')
      .max(CUSTOM_FIELD_LIMITS.options)
      .optional(),
  })
  .strict()
  .superRefine((def, ctx) => {
    if (def.type === 'select' && def.options === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['options'],
        message: 'a select field needs at least one option',
      });
    }
    if (def.type !== 'select' && def.options !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['options'],
        message: 'only select fields have options',
      });
    }
    def.options?.forEach((option, i) => {
      if (def.options?.indexOf(option) !== i) {
        ctx.addIssue({ code: 'custom', path: ['options', i], message: 'is a duplicate' });
      }
    });
  });

/** The field definitions of an asset type: at most 50, keys unique. */
export const fieldDefsSchema = z
  .array(fieldDefSchema)
  .max(CUSTOM_FIELD_LIMITS.fields)
  .superRefine((defs, ctx) => {
    defs.forEach((def, i) => {
      if (defs.findIndex((d) => d.key === def.key) !== i) {
        ctx.addIssue({ code: 'custom', path: [i, 'key'], message: 'is a duplicate' });
      }
    });
  }) satisfies z.ZodType<FieldDef[], unknown>;

/** Trims text; `null`, `''` and blank text mean "no value". */
function normalize(value: unknown): unknown {
  const v = typeof value === 'string' ? value.trim() : value;
  return v === '' || v === null ? undefined : v;
}

// Typed with a non-undefined input so it can follow `z.unknown().refine()` in a `.pipe()`.
function valueSchema(def: FieldDef): z.ZodType<unknown, NonNullable<unknown> | null> {
  switch (def.type) {
    case 'text':
      return z.string().max(CUSTOM_FIELD_LIMITS.text);
    case 'number':
      return z.number();
    case 'date':
      return z.iso.date('must be a date YYYY-MM-DD');
    case 'select': {
      const options = def.options ?? [];
      return z.string().refine((v) => options.includes(v), 'is not one of the options');
    }
  }
}

/**
 * Validates an asset's `custom_fields` against its type's definitions. Unknown keys are
 * rejected; empty values are left out of the result, so the stored object holds values only.
 */
export function customFieldsSchema(defs: readonly FieldDef[]) {
  const shape: Record<string, z.ZodType> = {};
  for (const def of defs) {
    const value = valueSchema(def);
    shape[def.key] = z.preprocess(
      normalize,
      def.required
        ? z
            .unknown()
            .refine((v) => v !== undefined, 'is required')
            .pipe(value)
        : value.optional(),
    );
  }
  return z
    .object(shape)
    .strict()
    .transform(
      (values) =>
        Object.fromEntries(Object.entries(values).filter(([, v]) => v !== undefined)) as Record<
          string,
          unknown
        >,
    );
}

export type FieldDefsChange = {
  /** Keys that are no longer defined. */
  removed_fields: string[];
  /** Keys whose type differs (not allowed once saved, B-32). */
  retyped_fields: string[];
  /** Options removed from a select field that stayed a select field. */
  removed_options: { key: string; option: string }[];
};

/** What an edit of an asset type's field definitions takes away from existing values. */
export function fieldDefsChange(
  before: readonly FieldDef[],
  after: readonly FieldDef[],
): FieldDefsChange {
  const change: FieldDefsChange = { removed_fields: [], retyped_fields: [], removed_options: [] };
  for (const old of before) {
    const now = after.find((d) => d.key === old.key);
    if (now === undefined) {
      change.removed_fields.push(old.key);
    } else if (now.type !== old.type) {
      change.retyped_fields.push(old.key);
    } else {
      for (const option of old.options ?? []) {
        if (!now.options?.includes(option)) change.removed_options.push({ key: old.key, option });
      }
    }
  }
  return change;
}
