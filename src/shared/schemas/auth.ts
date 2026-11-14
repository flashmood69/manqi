// Request and response bodies of /api/v1/auth (ARCHITECTURE §8, §9).

import { z } from 'zod';
import { ROLES } from '../domain/permissions.ts';

export const loginRequestSchema = z.object({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .pipe(z.email({ error: 'must be an email address' })),
  // Not trimmed: spaces are allowed in passwords. The upper bound keeps scrypt input sane.
  password: z.string().min(1, 'is required').max(1024),
});
export type LoginRequest = z.infer<typeof loginRequestSchema>;

/** The signed-in user as returned by login and /auth/me. */
export const sessionUserSchema = z.object({
  id: z.uuid(),
  email: z.string(),
  name: z.string(),
  role: z.enum(ROLES),
  /** Assigned sites; empty for admins, who are global. */
  site_ids: z.array(z.uuid()),
  /** Set by an admin's temporary password: the user must change it. */
  is_password_temporary: z.boolean(),
});
export type SessionUser = z.infer<typeof sessionUserSchema>;

export const sessionResponseSchema = z.object({ user: sessionUserSchema });
export type SessionResponse = z.infer<typeof sessionResponseSchema>;
