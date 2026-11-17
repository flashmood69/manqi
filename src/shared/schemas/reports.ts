// Report pages (PRD RPT-02–04, DECISIONS B-18, B-71, B-73): request schemas and response types.

import { z } from 'zod';
import type {
  BacklogAgeBand,
  BacklogSummary,
  MttrSummary,
  PmComplianceCounts,
  WorkloadRow,
} from '../domain/kpi.ts';
import { addDays } from '../domain/pm.ts';
import type { AssetHistoryEntry, AssetKind } from './assets.ts';
import { exportFormatSchema, exportOrPdfFormatSchema } from './common.ts';
import type { WoPriority, WoStatus } from './work-orders.ts';

/** The longest period a report covers (B-73), as for PM compliance (B-60). */
export const REPORT_MAX_DAYS = 366;

const dateSchema = z.iso.date('must be a date YYYY-MM-DD');

const periodShape = {
  from: dateSchema,
  to: dateSchema,
  site_id: z.uuid().optional(),
  format: exportFormatSchema,
};

function checkPeriod(v: { from: string; to: string }, ctx: z.RefinementCtx) {
  if (v.from > v.to) {
    ctx.addIssue({ code: 'custom', path: ['to'], message: 'must not be before from' });
  } else if (v.to >= addDays(v.from, REPORT_MAX_DAYS)) {
    ctx.addIssue({
      code: 'custom',
      path: ['to'],
      message: `must be at most ${REPORT_MAX_DAYS} days after from`,
    });
  }
}

// --- PM compliance trend ------------------------------------------------------------------

export const pmTrendQuerySchema = z.object(periodShape).superRefine(checkPeriod);
export type PmTrendQuery = z.infer<typeof pmTrendQuerySchema>;

export type PmTrendMonth = PmComplianceCounts & { month: string };
export type PmTrendReport = {
  from: string;
  to: string;
  grace_days: number;
  /** Every calendar month touched by the period, oldest first, by `due_on`. */
  months: PmTrendMonth[];
  totals: PmComplianceCounts;
};

// --- MTTR ---------------------------------------------------------------------------------

export const MTTR_GROUPS = ['asset', 'location'] as const;
export type MttrGroup = (typeof MTTR_GROUPS)[number];

export const mttrQuerySchema = z
  .object({
    ...periodShape,
    group: z.enum(MTTR_GROUPS).default('asset'),
    format: exportOrPdfFormatSchema,
  })
  .superRefine(checkPeriod);
export type MttrQuery = z.infer<typeof mttrQuerySchema>;

export type MttrRow = MttrSummary & {
  /** The asset or location; null for work without an asset or without a location above it. */
  asset_id: string | null;
  asset_code: string | null;
  asset_name: string | null;
  asset_kind: AssetKind | null;
  site_code: string | null;
};
export type MttrReport = {
  from: string;
  to: string;
  group: MttrGroup;
  rows: MttrRow[];
  totals: MttrSummary;
};

// --- Technician workload ------------------------------------------------------------------

export const workloadQuerySchema = z
  .object({ ...periodShape, format: exportOrPdfFormatSchema })
  .superRefine(checkPeriod);
export type WorkloadQuery = z.infer<typeof workloadQuerySchema>;

export type WorkloadReportRow = WorkloadRow & { name: string; disabled: boolean };
export type WorkloadReport = {
  from: string;
  to: string;
  /** False for a technician, who sees only their own row (PRD §13). */
  all_technicians: boolean;
  rows: WorkloadReportRow[];
};

// --- Backlog aging ------------------------------------------------------------------------

export const backlogQuerySchema = z.object({
  site_id: z.uuid().optional(),
  format: exportFormatSchema,
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
export type BacklogQuery = z.infer<typeof backlogQuerySchema>;

export type BacklogItem = {
  id: string;
  number: number;
  site_id: string;
  site_code: string;
  title: string;
  status: WoStatus;
  priority: WoPriority;
  /** The site day the work order was created, and its age band on the site's today. */
  created_on: string;
  band: BacklogAgeBand;
  assignee_name: string | null;
  asset_code: string | null;
};
export type BacklogSite = BacklogSummary & {
  site_id: string;
  site_code: string;
  site_name: string;
};
export type BacklogReport = {
  totals: BacklogSummary;
  sites: BacklogSite[];
  /** Oldest first. */
  items: BacklogItem[];
  items_total: number;
};

// --- Asset history ------------------------------------------------------------------------

export const assetHistoryReportQuerySchema = z
  .object({
    asset_id: z.uuid(),
    include_children: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    from: dateSchema.optional(),
    to: dateSchema.optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    offset: z.coerce.number().int().min(0).default(0),
    format: exportOrPdfFormatSchema,
  })
  .refine((v) => v.from === undefined || v.to === undefined || v.from <= v.to, {
    path: ['to'],
    message: 'must not be before from',
  });
export type AssetHistoryReportQuery = z.infer<typeof assetHistoryReportQuerySchema>;

export type AssetHistoryReportEntry = AssetHistoryEntry & {
  asset_id: string;
  asset_code: string;
  asset_name: string;
};
export type AssetHistoryReport = {
  asset: { id: string; code: string; name: string; site_code: string; time_zone: string };
  include_children: boolean;
  /** Assets covered: 1, or the asset and its descendants. */
  assets: number;
  items: AssetHistoryReportEntry[];
  total: number;
};
