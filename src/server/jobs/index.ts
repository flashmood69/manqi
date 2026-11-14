// Every job the scheduler runs (ARCHITECTURE §12). Add new jobs here.

import { heartbeatJob } from './heartbeat.ts';
import type { Job } from './scheduler.ts';

export const JOBS: Job[] = [heartbeatJob];
