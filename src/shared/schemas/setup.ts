// First-run setup (ARCHITECTURE §9 Bootstrap): /api/v1/setup.

import { z } from 'zod';
import { emailSchema, passwordSchema } from './auth.ts';

/** Trimmed, non-empty display name of a person. */
export const personNameSchema = z.string().trim().min(1, 'is required').max(200);

export const setupStatusSchema = z.object({ needed: z.boolean() });
export type SetupStatus = z.infer<typeof setupStatusSchema>;

export const setupRequestSchema = z.object({
  /** Idempotency key: a retry with the same op_id returns the first result. */
  op_id: z.uuid(),
  setup_token: z.string().trim().min(1, 'is required').max(200),
  name: personNameSchema,
  email: emailSchema,
  password: passwordSchema,
});
export type SetupRequest = z.infer<typeof setupRequestSchema>;
