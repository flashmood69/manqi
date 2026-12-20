// The `permissions` setting (PRD §13 "(setting)", DECISIONS B-110): the two rules of the
// permission matrix an admin may change, one `settings` row with a jsonb object; a missing row
// or missing fields mean the PRD defaults. Also the body of `PUT /settings/permissions`.

import { z } from 'zod';
import { DEFAULT_PERMISSION_SETTINGS } from '../domain/permissions.ts';

export const PERMISSION_SETTING_KEY = 'permissions';

export const permissionSettingsSchema = z.object({
  technician_create_corrective: z
    .boolean()
    .default(DEFAULT_PERMISSION_SETTINGS.technician_create_corrective),
  technician_execute_any: z.boolean().default(DEFAULT_PERMISSION_SETTINGS.technician_execute_any),
});

/** `PUT /settings/permissions`: both values. Saving equal values changes nothing. */
export const updatePermissionSettingsSchema = z
  .object({ technician_create_corrective: z.boolean(), technician_execute_any: z.boolean() })
  .strict();
