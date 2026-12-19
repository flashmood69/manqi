// /api/v1/users (Admin only) and the self-service password change (ARCHITECTURE §9,
// DECISIONS B-21, B-22).

import { z } from 'zod';
import { ROLES, type UserRole } from '../domain/permissions.ts';
import { emailSchema, passwordSchema } from './auth.ts';
import { exportFormatSchema, versionSchema } from './common.ts';
import { personNameSchema } from './setup.ts';

/** A user as the admin API returns it. Never contains the password hash. */
export type User = {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  /** Assigned sites; always empty for admins (global). */
  site_ids: string[];
  is_password_temporary: boolean;
  disabled_at: string | null;
  /** Bound to an SSO identity (DECISIONS B-103 point 2); an admin can unlink it. */
  sso_linked: boolean;
  version: number;
  created_at: string;
  updated_at: string;
};

export const USER_STATUSES = ['active', 'disabled', 'all'] as const;

export const userListQuerySchema = z.object({
  /** Part of the name or email. */
  q: z.string().trim().max(200).optional(),
  role: z.enum(ROLES).optional(),
  status: z.enum(USER_STATUSES).default('active'),
  site_id: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
  offset: z.coerce.number().int().min(0).default(0),
  format: exportFormatSchema,
});
export type UserListQuery = z.infer<typeof userListQuerySchema>;

/** Unique site ids (order kept). */
const siteIdsSchema = z
  .array(z.uuid())
  .max(500)
  .transform((ids) => [...new Set(ids)]);

export const createUserSchema = z.object({
  op_id: z.uuid(),
  email: emailSchema,
  name: personNameSchema,
  role: z.enum(ROLES),
  site_ids: siteIdsSchema.default([]),
  /** Typed (or generated in the browser) by the admin; changed by the user at sign-in (B-21). */
  temporary_password: passwordSchema,
});
export type CreateUser = z.infer<typeof createUserSchema>;

export const updateUserSchema = z
  .object({
    version: versionSchema,
    email: emailSchema.optional(),
    name: personNameSchema.optional(),
    role: z.enum(ROLES).optional(),
    site_ids: siteIdsSchema.optional(),
  })
  .strict()
  .refine((v) => v.email ?? v.name ?? v.role ?? v.site_ids, 'change at least one field');
export type UpdateUser = z.infer<typeof updateUserSchema>;

export const temporaryPasswordSchema = z.object({ password: passwordSchema });

export const changePasswordSchema = z
  .object({
    current_password: z.string().min(1, 'is required').max(1024),
    new_password: passwordSchema,
  })
  .refine((v) => v.new_password !== v.current_password, {
    message: 'must differ from the current password',
    path: ['new_password'],
  });
export type ChangePassword = z.infer<typeof changePasswordSchema>;
