// Server-side authorization (ARCHITECTURE §9, CLAUDE.md rule 3): every route calls authorize()
// with the action from the permission matrix. Hiding a button in the UI is not a control.

import type { FastifyRequest } from 'fastify';
import {
  type Action,
  can,
  DEFAULT_PERMISSION_SETTINGS,
  type PermissionResource,
} from '../../shared/domain/permissions.ts';
import { AppError } from '../../shared/errors.ts';
import type { SessionUser } from '../../shared/schemas/auth.ts';
import { requireUser } from './auth.ts';

/**
 * The signed-in user if they may perform `action` (on `resource`); otherwise 401 when signed
 * out, 403 when not allowed. The matrix settings are read from `settings` by a later task;
 * until then the PRD defaults apply.
 */
export function authorize(
  request: FastifyRequest,
  action: Action,
  resource?: PermissionResource,
): SessionUser {
  const user = requireUser(request);
  if (!can(user, action, resource, DEFAULT_PERMISSION_SETTINGS)) {
    throw new AppError('FORBIDDEN', 'You are not allowed to do this.', { action });
  }
  return user;
}

/** Sites a list query must be limited to: null for admins (all sites), else the user's sites. */
export function siteScope(user: SessionUser): readonly string[] | null {
  return user.role === 'admin' ? null : user.site_ids;
}
