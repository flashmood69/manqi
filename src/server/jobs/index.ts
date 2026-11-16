// Every job the scheduler runs (ARCHITECTURE §12). Add new jobs here.

import { pmGenerateJob } from './pm-generate.ts';
import type { Job } from './scheduler.ts';

export const JOBS: Job[] = [pmGenerateJob];
