// /api/v1/audit-events: the read-only audit log (PRD IAM-06, WO-10; DECISIONS B-24).

import { z } from 'zod';

export type AuditActorType = 'user' | 'api_key' | 'system';

export type AuditEventItem = {
  id: string;
  occurred_at: string;
  actor_type: AuditActorType;
  actor_id: string | null;
  /** The user's or API key's name; null for the system. */
  actor_name: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  site_id: string | null;
  site_code: string | null;
  details: Record<string, unknown>;
};

/** Rows in one CSV export; the file says when it was cut off. */
export const AUDIT_EXPORT_MAX_ROWS = 10_000;

const nameSchema = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[a-z_.]+$/, 'must be lower-case letters, _ and .');

export const auditQuerySchema = z
  .object({
    entity_type: nameSchema.optional(),
    entity_id: z.string().trim().min(1).max(200).optional(),
    actor_id: z.uuid().optional(),
    action: nameSchema.optional(),
    site_id: z.uuid().optional(),
    /** Inclusive lower bound (ISO instant with offset or Z). */
    from: z.iso.datetime({ offset: true }).optional(),
    /** Exclusive upper bound. */
    to: z.iso.datetime({ offset: true }).optional(),
    /** Absent: the paged list; csv or json: a download of the whole filtered list. */
    format: z.enum(['csv', 'json']).optional(),
    limit: z.coerce.number().int().min(1).max(500).default(50),
    offset: z.coerce.number().int().min(0).default(0),
  })
  .refine((q) => !q.from || !q.to || new Date(q.from) < new Date(q.to), {
    message: 'must be after from',
    path: ['to'],
  });
export type AuditQuery = z.infer<typeof auditQuerySchema>;
