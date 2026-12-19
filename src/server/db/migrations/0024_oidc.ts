// OIDC single sign-on (PRD IAM-05, DECISIONS A-12, B-103).
//
// - users.oidc_issuer + users.oidc_subject: the provider identity a user is bound to after the
//   first email match (B-103 point 2). Both or neither; one identity belongs to one user.
// - users.password_hash becomes nullable: auto-provisioned users have no password until an admin
//   sets a temporary one (B-103 point 6). The existing `<> ''` check still applies to a value.
// - sessions.auth_method: how the session was opened; the temporary-password gate applies to
//   password sessions only (B-103 point 7). Existing sessions are password sessions.

import { type Kysely, sql } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('users')
    .addColumn('oidc_issuer', 'text')
    .addColumn('oidc_subject', 'text')
    .execute();
  await db.schema
    .alterTable('users')
    .addCheckConstraint(
      'users_oidc_identity_check',
      // Spelled out: a comparison with NULL would let one part alone pass the check.
      sql`(oidc_issuer is null and oidc_subject is null)
        or (oidc_issuer is not null and oidc_subject is not null
          and oidc_issuer <> '' and oidc_subject <> '')`,
    )
    .execute();
  await db.schema
    .alterTable('users')
    .addUniqueConstraint('users_oidc_identity_key', ['oidc_issuer', 'oidc_subject'])
    .execute();

  await db.schema
    .alterTable('users')
    .alterColumn('password_hash', (c) => c.dropNotNull())
    .execute();

  await db.schema
    .alterTable('sessions')
    .addColumn('auth_method', 'text', (c) => c.notNull().defaultTo('password'))
    .execute();
  await db.schema
    .alterTable('sessions')
    .addCheckConstraint('sessions_auth_method_check', sql`auth_method in ('password', 'oidc')`)
    .execute();
}
