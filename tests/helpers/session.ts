// Signed-in requests for integration tests: a user with a session created directly in the
// database (like the factories), and the headers a same-origin browser would send.

import { createHash, randomBytes } from 'node:crypto';
import type { Insertable } from 'kysely';
import type { Db } from '../../src/server/db/connection.ts';
import type { UsersTable } from '../../src/server/db/schema.ts';
import type { UserRole } from '../../src/shared/domain/permissions.ts';
import { insertSession, insertUser, insertUserSite } from '../factories.ts';

/** Headers of a same-origin request to the test app (public URL http://localhost:3000). */
export const SAME_ORIGIN = { host: 'localhost:3000', origin: 'http://localhost:3000' };

export type SignedIn = {
  user: { id: string; role: UserRole; email: string };
  headers: Record<string, string>;
};

/** A user of `role` assigned to `siteIds`, with a valid session. */
export async function signedIn(
  db: Db,
  role: UserRole,
  siteIds: string[] = [],
  overrides: Partial<Insertable<UsersTable>> = {},
): Promise<SignedIn> {
  const user = await insertUser(db, { role, ...overrides });
  for (const siteId of siteIds) await insertUserSite(db, { user_id: user.id, site_id: siteId });
  const token = randomBytes(32).toString('base64url');
  // Far in the future, so tests with a fixed clock never see it expire.
  await insertSession(db, {
    user_id: user.id,
    token_hash: createHash('sha256').update(token).digest('hex'),
    expires_at: new Date('2099-01-01T00:00:00.000Z'),
  });
  return {
    user: { id: user.id, role: user.role, email: user.email },
    headers: { ...SAME_ORIGIN, cookie: `manqi_session=${token}` },
  };
}
