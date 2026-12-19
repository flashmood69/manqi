// /api/v1/backups: the *Backups* section of the System page (DECISIONS B-100 points 1, 5, 7).
// Admins only (`backups.manage`). Registered when the app has a backup directory (always in
// main.ts).

import type { FastifyInstance } from 'fastify';
import { updateBackupSettingsSchema } from '../../../shared/schemas/backup.ts';
import type { Db } from '../../db/connection.ts';
import { authorize } from '../../http/authorize.ts';
import { type BackupPageDeps, backupStatus, saveBackupSettings, startBackup } from './service.ts';

export async function backupRoutes(
  app: FastifyInstance,
  options: { db: Db; backup: Omit<BackupPageDeps, 'db'>; now: () => Date },
): Promise<void> {
  const { db } = options;
  const deps: BackupPageDeps = { ...options.backup, db };
  // Runs started by *Back up now*: closing the app waits for them, like the scheduler's.
  const running = new Set<Promise<unknown>>();
  app.addHook('onClose', async () => {
    await Promise.allSettled([...running]);
  });

  app.get('/backups', async (request) => {
    authorize(request, 'backups.manage');
    return backupStatus(deps, request.now);
  });

  app.put('/backups/settings', async (request) => {
    const user = authorize(request, 'backups.manage');
    const body = updateBackupSettingsSchema.parse(request.body);
    return saveBackupSettings({ db, now: request.now, user }, body);
  });

  app.post('/backups/run', async (request, reply) => {
    const user = authorize(request, 'backups.manage');
    const log = request.log.child({ module: 'backup' });
    const { id, done } = await startBackup({ db, now: request.now, user }, deps, options.now, log);
    const run = done
      .catch((err: unknown) => log.error({ err, run_id: id }, 'Back up now: recording failed'))
      .finally(() => running.delete(run));
    running.add(run);
    reply.status(202);
    return { id };
  });
}
