// Demo job (M1): does nothing but log. Its job_state row shows the scheduler is alive.
// Remove it once a real periodic job (sessions.cleanup in M2, pm.generate in M6) exists.

import type { Job } from './scheduler.ts';

export const heartbeatJob: Job = {
  name: 'system.heartbeat',
  intervalMs: 5 * 60_000,
  run: async ({ log }) => {
    log.debug({}, 'Scheduler heartbeat');
  },
};
