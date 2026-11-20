// Every job the scheduler runs (ARCHITECTURE §12). Add new jobs here.

import { lowStockJob } from './low-stock.ts';
import { pmGenerateJob } from './pm-generate.ts';
import type { Job } from './scheduler.ts';
import { telemetryRetentionJob, telemetryRollupJob } from './telemetry.ts';

export const JOBS: Job[] = [pmGenerateJob, lowStockJob, telemetryRollupJob, telemetryRetentionJob];
