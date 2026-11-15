// Device API keys (ARCHITECTURE §9, DECISIONS A-23, B-25): `mq_<prefix>_<secret>`.
// Only the SHA-256 of the whole key is stored; the key is returned once, by the request that
// creates it. Keys are scoped to sites, revoked (never deleted, never restored) and cannot be
// edited: to change one, revoke it and create a new one.

import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { AppError } from '../../../shared/errors.ts';
import { newId } from '../../../shared/ids.ts';
import type { ApiKey, CreateApiKey, CreatedApiKey } from '../../../shared/schemas/api-keys.ts';
import type { SessionUser } from '../../../shared/schemas/auth.ts';
import type { ListResponse } from '../../../shared/schemas/common.ts';
import { audit, userActor } from '../../audit.ts';
import type { Db } from '../../db/connection.ts';
import { isUniqueViolation } from '../../db/errors.ts';

const PREFIX_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
const PREFIX_LENGTH = 8;
/** `last_used_at` is written at most this often per key (B-25). */
export const LAST_USED_RESOLUTION_MS = 60_000;

const KEY_FORMAT = /^mq_([a-z0-9]{8})_([A-Za-z0-9_-]{43})$/;

function newPrefix(): string {
  let prefix = '';
  for (let i = 0; i < PREFIX_LENGTH; i += 1)
    prefix += PREFIX_ALPHABET[randomInt(PREFIX_ALPHABET.length)];
  return prefix;
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/** The prefix of a well-formed key, or null. */
export function parseApiKey(key: string): { prefix: string } | null {
  const m = KEY_FORMAT.exec(key);
  return m ? { prefix: m[1] as string } : null;
}

// ── Checking a key (REST ingest and MQTT, M12) ──────────────────────

export type AuthenticatedKey = { id: string; name: string; prefix: string; site_ids: string[] };

/**
 * The key's identity and sites if `key` is a valid, unrevoked key with at least one site;
 * otherwise null. Records `last_used_at`, at most once a minute.
 */
export async function authenticateApiKey(
  ctx: { db: Db; now: Date },
  key: string,
): Promise<AuthenticatedKey | null> {
  const parsed = parseApiKey(key);
  if (!parsed) return null;
  const row = await ctx.db
    .selectFrom('api_keys')
    .select(['id', 'name', 'prefix', 'key_hash', 'revoked_at', 'last_used_at'])
    .where('prefix', '=', parsed.prefix)
    .executeTakeFirst();
  if (!row || row.revoked_at !== null) return null;
  const same = timingSafeEqual(Buffer.from(sha256(key), 'hex'), Buffer.from(row.key_hash, 'hex'));
  if (!same) return null;

  const sites = await ctx.db
    .selectFrom('api_key_sites')
    .innerJoin('sites', 'sites.id', 'api_key_sites.site_id')
    .select('api_key_sites.site_id')
    .where('api_key_sites.api_key_id', '=', row.id)
    .where('sites.archived_at', 'is', null)
    .orderBy('api_key_sites.site_id')
    .execute();
  if (sites.length === 0) return null;

  if (
    !row.last_used_at ||
    ctx.now.getTime() - row.last_used_at.getTime() >= LAST_USED_RESOLUTION_MS
  ) {
    await ctx.db
      .updateTable('api_keys')
      .set({ last_used_at: ctx.now })
      .where('id', '=', row.id)
      .execute();
  }
  return { id: row.id, name: row.name, prefix: row.prefix, site_ids: sites.map((s) => s.site_id) };
}

// ── Admin API ───────────────────────────────────────────────────────

export type ApiKeysContext = { db: Db; now: Date; user: SessionUser };

async function loadKeys(
  db: Db,
  where: { id?: string; includeRevoked: boolean },
): Promise<ApiKey[]> {
  let q = db
    .selectFrom('api_keys as k')
    .innerJoin('users as u', 'u.id', 'k.created_by')
    .select([
      'k.id',
      'k.name',
      'k.prefix',
      'k.created_by',
      'u.name as created_by_name',
      'k.created_at',
      'k.last_used_at',
      'k.revoked_at',
    ]);
  if (where.id) q = q.where('k.id', '=', where.id);
  if (!where.includeRevoked) q = q.where('k.revoked_at', 'is', null);
  const rows = await q.orderBy('k.name').orderBy('k.id').execute();
  const ids = rows.map((r) => r.id);
  const siteRows =
    ids.length === 0
      ? []
      : await db
          .selectFrom('api_key_sites')
          .select(['api_key_id', 'site_id'])
          .where('api_key_id', 'in', ids)
          .orderBy('site_id')
          .execute();
  return rows.map((r) => ({
    ...r,
    site_ids: siteRows.filter((s) => s.api_key_id === r.id).map((s) => s.site_id),
    created_at: r.created_at.toISOString(),
    last_used_at: r.last_used_at?.toISOString() ?? null,
    revoked_at: r.revoked_at?.toISOString() ?? null,
  }));
}

async function loadKey(db: Db, id: string): Promise<ApiKey> {
  const [key] = await loadKeys(db, { id, includeRevoked: true });
  if (!key) throw new AppError('NOT_FOUND', 'API key not found.', { id });
  return key;
}

export async function listApiKeys(
  ctx: ApiKeysContext,
  query: { include_revoked: boolean },
): Promise<ListResponse<ApiKey>> {
  const items = await loadKeys(ctx.db, { includeRevoked: query.include_revoked });
  return { items, total: items.length };
}

/** Creates a key; the secret is in this result only. A retried op_id returns `secret: null`. */
export async function createApiKey(
  ctx: ApiKeysContext,
  input: CreateApiKey,
): Promise<CreatedApiKey> {
  const sites = await ctx.db
    .selectFrom('sites')
    .select('id')
    .where('id', 'in', input.site_ids)
    .where('archived_at', 'is', null)
    .execute();
  if (sites.length !== input.site_ids.length) {
    throw new AppError('VALIDATION_FAILED', 'The request is invalid.', {
      issues: [{ path: 'site_ids', message: 'contains an unknown or archived site' }],
    });
  }

  // A prefix collision (36^8 possibilities) is retried with a new prefix.
  for (let attempt = 1; ; attempt += 1) {
    const prefix = newPrefix();
    const secret = `mq_${prefix}_${randomBytes(32).toString('base64url')}`;
    try {
      return await ctx.db.transaction().execute(async (trx) => {
        const row = await trx
          .insertInto('api_keys')
          .values({
            id: newId(),
            op_id: input.op_id,
            name: input.name,
            prefix,
            key_hash: sha256(secret),
            created_by: ctx.user.id,
            created_at: ctx.now,
            updated_at: ctx.now,
          })
          .onConflict((oc) => oc.column('op_id').doNothing())
          .returning('id')
          .executeTakeFirst();
        if (!row) {
          const existing = await trx
            .selectFrom('api_keys')
            .select('id')
            .where('op_id', '=', input.op_id)
            .executeTakeFirstOrThrow();
          return { api_key: await loadKey(trx, existing.id), secret: null };
        }
        await trx
          .insertInto('api_key_sites')
          .values(input.site_ids.map((siteId) => ({ api_key_id: row.id, site_id: siteId })))
          .execute();
        await audit(
          trx,
          { now: ctx.now, actor: userActor(ctx.user) },
          {
            action: 'api_key.create',
            entity_type: 'api_key',
            entity_id: row.id,
            details: { name: input.name, prefix, site_ids: input.site_ids },
          },
        );
        return { api_key: await loadKey(trx, row.id), secret };
      });
    } catch (err) {
      if (attempt < 3 && isUniqueViolation(err, 'api_keys_prefix_key')) continue;
      throw err;
    }
  }
}

/** Revokes a key for good (B-25). Repeating it changes nothing. */
export async function revokeApiKey(ctx: ApiKeysContext, id: string): Promise<ApiKey> {
  return ctx.db.transaction().execute(async (trx) => {
    const current = await trx
      .selectFrom('api_keys')
      .select(['id', 'name', 'prefix', 'revoked_at'])
      .where('id', '=', id)
      .forUpdate()
      .executeTakeFirst();
    if (!current) throw new AppError('NOT_FOUND', 'API key not found.', { id });
    if (current.revoked_at === null) {
      await trx
        .updateTable('api_keys')
        .set({ revoked_at: ctx.now, updated_at: ctx.now })
        .where('id', '=', id)
        .execute();
      await audit(
        trx,
        { now: ctx.now, actor: userActor(ctx.user) },
        {
          action: 'api_key.revoke',
          entity_type: 'api_key',
          entity_id: id,
          details: { name: current.name, prefix: current.prefix },
        },
      );
    }
    return loadKey(trx, id);
  });
}
