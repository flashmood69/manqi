// /api/v1/api-keys: device keys, Admin only (ARCHITECTURE §9, DECISIONS A-23, B-25).

import { z } from 'zod';
import { exportFormatSchema, textSchema } from './common.ts';

/** An API key as listed. The secret is never stored; only its SHA-256. */
export type ApiKey = {
  id: string;
  name: string;
  /** The `<prefix>` of `mq_<prefix>_<secret>`; also the MQTT username. */
  prefix: string;
  site_ids: string[];
  created_by: string;
  created_by_name: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
};

export type CreatedApiKey = {
  api_key: ApiKey;
  /**
   * The whole key `mq_<prefix>_<secret>`, returned only by the request that created it;
   * null when a retried request (same op_id) finds the key already made.
   */
  secret: string | null;
};

export const createApiKeySchema = z.object({
  op_id: z.uuid(),
  name: textSchema(),
  /** At least one site: there is no all-sites key (A-23). */
  site_ids: z
    .array(z.uuid())
    .min(1, 'choose at least one site')
    .max(500)
    .transform((ids) => [...new Set(ids)]),
});
export type CreateApiKey = z.infer<typeof createApiKeySchema>;

export const apiKeyListQuerySchema = z.object({
  format: exportFormatSchema,
  include_revoked: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
});
