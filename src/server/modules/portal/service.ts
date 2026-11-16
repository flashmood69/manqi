// The public request portal (PRD WO-06, WO-12, DECISIONS B-05, B-27, B-28, B-45): reporting a
// problem without an account. A scanned label proves the reporter stood in front of the asset;
// without one, the site must also take reports without a label, and its PIN applies.
//
// Nothing here needs a session, so nothing here may return internal data: sites by name, work
// categories by label, assets by code and name (only after the site and its PIN), and a
// request's public status.

import { createHash, createHmac, randomBytes } from 'node:crypto';
import { publicRequestStatus } from '../../../shared/domain/requests.ts';
import { AppError } from '../../../shared/errors.ts';
import { newId } from '../../../shared/ids.ts';
import type {
  LabelResolution,
  PortalAsset,
  PortalAssetSearch,
  PortalForm,
  PortalRequest,
  PortalRequestCreated,
  PortalRequestStatus,
  PublicCategory,
} from '../../../shared/schemas/portal.ts';
import { audit } from '../../audit.ts';
import type { Db } from '../../db/connection.ts';
import { likeContains } from '../../db/sql.ts';
import { qrSecret } from '../../qr/secret.ts';
import { verifyLabelToken } from '../../qr/token.ts';
import { verifyPassword } from '../auth/service.ts';
import { notifyRequestSubmitted } from '../requests/notify.ts';
import { checkRequestCategory } from '../requests/service.ts';

export type PortalContext = { db: Db; now: Date; publicUrl: string; portalUrl: string };

/** The answer for a site that does not take these reports: the same as for no site at all. */
function noSuchSite(): AppError {
  return new AppError('NOT_FOUND', 'This site does not take reports here.');
}

function invalid(path: string, message: string): AppError {
  return new AppError('VALIDATION_FAILED', 'The request is invalid.', {
    issues: [{ path, message }],
  });
}

/** Active work categories in their order (B-30), as reporters see them. */
async function publicCategories(db: Db): Promise<PublicCategory[]> {
  return db
    .selectFrom('lookups')
    .select(['id', 'label'])
    .where('category', '=', 'work_category')
    .where('archived_at', 'is', null)
    .orderBy('sort_order')
    .orderBy('label')
    .orderBy('id')
    .execute();
}

/** The form without a label: sites that take such reports, and the categories. */
export async function portalForm(ctx: PortalContext): Promise<PortalForm> {
  const sites = await ctx.db
    .selectFrom('sites')
    .select(['id', 'name', 'portal_pin_hash'])
    .where('archived_at', 'is', null)
    .where('is_portal_enabled', '=', true)
    .where('is_portal_without_qr', '=', true)
    .orderBy('name')
    .orderBy('id')
    .execute();
  return {
    sites: sites.map((s) => ({ id: s.id, name: s.name, needs_pin: s.portal_pin_hash !== null })),
    categories: await publicCategories(ctx.db),
  };
}

/** What a scanned label opens for a reporter without a session (B-28, B-29). */
export async function resolveLabel(
  ctx: PortalContext,
  code: string,
  token: string | undefined,
): Promise<LabelResolution> {
  // Through the sign-in page, which goes straight on to the asset when already signed in:
  // a signed-out staff member is never sent back to this public form (B-27).
  const staff_url = `${ctx.publicUrl}/login?next=${encodeURIComponent(`/a/${code}`)}`;
  const asset = await ctx.db
    .selectFrom('assets as a')
    .innerJoin('sites as s', 's.id', 'a.site_id')
    .select([
      'a.id',
      'a.code',
      'a.name',
      'a.archived_at',
      's.id as site_id',
      's.name as site_name',
      's.is_portal_enabled',
      's.archived_at as site_archived_at',
    ])
    .where('a.code', '=', code)
    .executeTakeFirst();
  const secret = await qrSecret(ctx.db, ctx.now);
  // An unknown code and a wrong token look the same, so codes cannot be probed.
  if (!asset || asset.archived_at !== null || !verifyLabelToken(secret, asset.id, token)) {
    return { result: 'unsigned', staff_url };
  }
  if (!asset.is_portal_enabled || asset.site_archived_at !== null) {
    return { result: 'closed', staff_url };
  }
  return {
    result: 'form',
    site: { id: asset.site_id, name: asset.site_name },
    asset: { id: asset.id, code: asset.code, name: asset.name },
    categories: await publicCategories(ctx.db),
    staff_url,
  };
}

/**
 * A site that takes reports without a label, after its PIN (when set). Other sites, and wrong
 * PINs, are refused; the PIN is compared with its scrypt hash.
 */
async function openSiteWithoutLabel(db: Db, siteId: string, pin: string | undefined) {
  const site = await db
    .selectFrom('sites')
    .select(['id', 'portal_pin_hash'])
    .where('id', '=', siteId)
    .where('archived_at', 'is', null)
    .where('is_portal_enabled', '=', true)
    .where('is_portal_without_qr', '=', true)
    .executeTakeFirst();
  if (!site) throw noSuchSite();
  if (site.portal_pin_hash !== null) {
    const ok = pin !== undefined && pin !== '' && (await verifyPassword(pin, site.portal_pin_hash));
    if (!ok) throw new AppError('PORTAL_PIN_WRONG', 'The PIN is not correct.');
  }
  return site;
}

/** Active assets of a site that takes reports without a label, by code or name (B-05, B-45). */
export async function searchPortalAssets(
  ctx: PortalContext,
  input: PortalAssetSearch,
): Promise<PortalAsset[]> {
  await openSiteWithoutLabel(ctx.db, input.site_id, input.pin);
  return ctx.db
    .selectFrom('assets')
    .select(['id', 'code', 'name'])
    .where('site_id', '=', input.site_id)
    .where('archived_at', 'is', null)
    .where((eb) =>
      eb.or([
        eb('code', 'ilike', likeContains(input.q)),
        eb('name', 'ilike', likeContains(input.q)),
      ]),
    )
    .orderBy('code')
    .orderBy('id')
    .limit(10)
    .execute();
}

/**
 * The status token of a portal request, derived from its op_id with the label secret: a retry
 * with the same op_id gets the same link back, and only its SHA-256 is stored (B-45).
 */
function statusToken(secret: Buffer, opId: string): string {
  return createHmac('sha256', secret)
    .update(`request-status:${opId}`)
    .digest('base64url')
    .slice(0, 22);
}

function tokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function statusUrl(ctx: PortalContext, token: string): string {
  return `${ctx.portalUrl}/r/${token}`;
}

/**
 * Files a report without an account (B-05, B-28): with a valid scanned label for that asset's
 * site, or for a site that takes reports without a label (and its PIN). A filled honeypot gets
 * a believable answer and nothing is stored. A retry with the same op_id returns the same
 * reference and link.
 */
export async function createPortalRequest(
  ctx: PortalContext,
  input: PortalRequest,
): Promise<PortalRequestCreated> {
  if (input.website !== '') {
    return {
      number: 100_000 + randomBytes(2).readUInt16BE(),
      status_url: statusUrl(ctx, randomBytes(16).toString('base64url').slice(0, 22)),
    };
  }
  const secret = await qrSecret(ctx.db, ctx.now);
  const token = statusToken(secret, input.op_id);

  return ctx.db.transaction().execute(async (trx) => {
    const existing = await trx
      .selectFrom('work_requests')
      .select(['number', 'source'])
      .where('op_id', '=', input.op_id)
      .executeTakeFirst();
    if (existing) {
      if (existing.source !== 'portal') throw invalid('op_id', 'was already used');
      return { number: existing.number, status_url: statusUrl(ctx, token) };
    }

    let siteId: string;
    let assetId: string | null;
    if (input.label) {
      const asset = await trx
        .selectFrom('assets as a')
        .innerJoin('sites as s', 's.id', 'a.site_id')
        .select(['a.id', 'a.site_id'])
        .where('a.id', '=', input.label.asset_id)
        .where('a.archived_at', 'is', null)
        .where('s.archived_at', 'is', null)
        .where('s.is_portal_enabled', '=', true)
        .executeTakeFirst();
      if (!asset || !verifyLabelToken(secret, asset.id, input.label.k)) throw noSuchSite();
      siteId = asset.site_id;
      assetId = asset.id;
    } else {
      // The schema guarantees a site when there is no label.
      const site = await openSiteWithoutLabel(trx, input.site_id as string, input.pin);
      siteId = site.id;
      assetId = input.asset_id;
      if (assetId !== null) {
        const asset = await trx
          .selectFrom('assets')
          .select('id')
          .where('id', '=', assetId)
          .where('site_id', '=', siteId)
          .where('archived_at', 'is', null)
          .executeTakeFirst();
        if (!asset) throw invalid('asset_id', 'must be an active asset of the site');
      }
    }
    await checkRequestCategory(trx, input.category_id);

    const row = await trx
      .insertInto('work_requests')
      .values({
        id: newId(),
        op_id: input.op_id,
        site_id: siteId,
        asset_id: assetId,
        category_id: input.category_id,
        description: input.description,
        source: 'portal',
        reporter_name: input.reporter_name,
        reporter_contact: input.reporter_contact,
        status_token_hash: tokenHash(token),
        created_at: ctx.now,
        updated_at: ctx.now,
      })
      .onConflict((oc) => oc.column('op_id').doNothing())
      .returning(['id', 'number'])
      .executeTakeFirst();
    if (!row) {
      // A concurrent retry with the same op_id won the insert.
      const winner = await trx
        .selectFrom('work_requests')
        .select('number')
        .where('op_id', '=', input.op_id)
        .executeTakeFirstOrThrow();
      return { number: winner.number, status_url: statusUrl(ctx, token) };
    }
    await audit(
      trx,
      { now: ctx.now, actor: { type: 'system' } },
      {
        action: 'work_request.create',
        entity_type: 'work_request',
        entity_id: row.id,
        site_id: siteId,
        details: {
          number: row.number,
          source: 'portal',
          via: input.label ? 'label' : 'form',
          asset_id: assetId,
          category_id: input.category_id,
        },
      },
    );
    await notifyRequestSubmitted(trx, ctx.now, {
      request: {
        id: row.id,
        site_id: siteId,
        number: row.number,
        category_id: input.category_id,
        description: input.description,
      },
      actorId: null,
    });
    return { number: row.number, status_url: statusUrl(ctx, token) };
  });
}

/** The public status of a report, by the token of its status link (B-05). */
export async function portalRequestStatus(
  ctx: PortalContext,
  token: string,
): Promise<PortalRequestStatus> {
  const row = await ctx.db
    .selectFrom('work_requests as r')
    .innerJoin('sites as s', 's.id', 'r.site_id')
    .leftJoin('work_orders as wo', 'wo.request_id', 'r.id')
    .select([
      'r.number',
      'r.status',
      'r.created_at',
      's.name as site_name',
      's.time_zone',
      'wo.status as wo_status',
    ])
    .where('r.status_token_hash', '=', tokenHash(token))
    .executeTakeFirst();
  if (!row) throw new AppError('NOT_FOUND', 'No report has this link.');
  return {
    number: row.number,
    status: publicRequestStatus(row.status, row.wo_status),
    site_name: row.site_name,
    time_zone: row.time_zone,
    created_at: row.created_at.toISOString(),
  };
}
