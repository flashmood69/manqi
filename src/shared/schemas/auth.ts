// Request and response bodies of /api/v1/auth (ARCHITECTURE §8, §9).

import { z } from 'zod';
import { ROLES } from '../domain/permissions.ts';
import { LOCALES } from '../i18n/locales.ts';
import { permissionSettingsSchema } from './settings.ts';

/** Minimum length of a new password (no composition rules, NIST SP 800-63B). */
export const PASSWORD_MIN_LENGTH = 12;

/** A password being set (setup, admin, change). Logins accept any non-empty password. */
export const passwordSchema = z
  .string()
  .min(PASSWORD_MIN_LENGTH, `must be at least ${PASSWORD_MIN_LENGTH} characters`)
  .max(1024);

/** Lower-cased, trimmed email address. */
export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email({ error: 'must be an email address' }));

export const loginRequestSchema = z.object({
  email: emailSchema,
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
  /** The installation's matrix settings (B-110); missing in packages stored before them. */
  permission_settings: permissionSettingsSchema.optional(),
  /** The UI language the user chose (B-114); null: the browser's. Missing in older packages. */
  locale: z.enum(LOCALES).nullable().optional(),
});
export type SessionUser = z.infer<typeof sessionUserSchema>;

export const sessionResponseSchema = z.object({ user: sessionUserSchema });
export type SessionResponse = z.infer<typeof sessionResponseSchema>;

/** `PUT /auth/locale`: one's own UI language; null goes back to the browser's. */
export const changeLocaleSchema = z.object({ locale: z.enum(LOCALES).nullable() }).strict();
export type ChangeLocale = z.infer<typeof changeLocaleSchema>;
