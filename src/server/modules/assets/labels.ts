// Asset labels (PRD AST-04, DECISIONS B-20, B-28, B-29, B-36): the signed label URL, what a
// scanned label opens for a signed-in user, the QR image and the A4 label sheet.

import { can } from '../../../shared/domain/permissions.ts';
import { AppError } from '../../../shared/errors.ts';
import { t } from '../../../shared/i18n/index.ts';
import {
  type AssetLabelQuery,
  type AssetResolution,
  MAX_LABELS,
} from '../../../shared/schemas/assets.ts';
import type { SessionUser } from '../../../shared/schemas/auth.ts';
import type { Db } from '../../db/connection.ts';
import { siteScope } from '../../http/authorize.ts';
import { labelSheetPdf, qrSvg } from '../../qr/render.ts';
import { qrSecret } from '../../qr/secret.ts';
import { labelToken, labelUrl } from '../../qr/token.ts';
import { filteredAssets, orderedAssets } from './service.ts';

export type LabelContext = { db: Db; now: Date; portalUrl: string };

/** The URL in an asset's QR code: `${MANQI_PORTAL_URL}/a/<CODE>?k=<token>` (B-28). */
export async function assetLabelUrl(
  ctx: LabelContext,
  asset: { id: string; code: string },
): Promise<string> {
  const secret = await qrSecret(ctx.db, ctx.now);
  return labelUrl(ctx.portalUrl, asset.code, labelToken(secret, asset.id));
}

/**
 * What `/a/<CODE>` opens for a signed-in user (B-29); the label token is ignored (B-28).
 * Unknown codes and assets of other sites answer the same, so codes cannot be probed.
 */
export async function resolveAssetCode(
  ctx: { db: Db; user: SessionUser },
  code: string,
): Promise<AssetResolution> {
  const row = await ctx.db
    .selectFrom('assets')
    .select(['id', 'site_id', 'code', 'name', 'kind', 'archived_at'])
    .where('code', '=', code)
    .executeTakeFirst();
  if (!row) return { result: 'no_access' };
  if (can(ctx.user, 'assets.view', { site_id: row.site_id })) {
    return { result: 'asset', asset_id: row.id };
  }
  if (row.archived_at === null && can(ctx.user, 'requests.submit', { site_id: row.site_id })) {
    const { id, site_id, name, kind } = row;
    return { result: 'request', asset: { id, site_id, code: row.code, name, kind } };
  }
  return { result: 'no_access' };
}

/** The QR image of an asset the user may manage; others are reported as not found. */
export async function assetQrSvg(
  ctx: LabelContext & { user: SessionUser },
  id: string,
): Promise<string> {
  const row = await ctx.db
    .selectFrom('assets')
    .select(['id', 'site_id', 'code'])
    .where('id', '=', id)
    .executeTakeFirst();
  if (!row || !can(ctx.user, 'assets.manage', { site_id: row.site_id })) {
    throw new AppError('NOT_FOUND', 'Asset not found.', { id });
  }
  return qrSvg(await assetLabelUrl(ctx, row));
}

function nothingToPrint(message: string): AppError {
  return new AppError('VALIDATION_FAILED', 'The request is invalid.', {
    issues: [{ path: '', message }],
  });
}

/**
 * The label sheet for the filtered assets of the sites the user manages, archived ones left
 * out; at most 600 labels (B-36).
 */
export async function assetLabelSheet(
  ctx: LabelContext & { user: SessionUser },
  query: AssetLabelQuery,
): Promise<Buffer> {
  // Admins manage every site; managers all of theirs (assets.manage is site-scoped).
  const scope = siteScope(ctx.user);
  if (scope !== null && scope.length === 0)
    throw nothingToPrint('no assets match: nothing to print');

  const base = filteredAssets(ctx.db, scope, { ...query, include_archived: false });
  const { total } = await base
    .select((eb) => eb.fn.countAll<number>().as('total'))
    .executeTakeFirstOrThrow();
  if (total === 0) throw nothingToPrint('no assets match: nothing to print');
  if (total > MAX_LABELS) {
    throw nothingToPrint(
      `at most ${MAX_LABELS} labels per sheet (${total} match): narrow the filter`,
    );
  }
  const rows = await orderedAssets(base, query.sort).execute();
  const sites = await ctx.db
    .selectFrom('sites')
    .select(['id', 'code'])
    .where('id', 'in', [...new Set(rows.map((r) => r.site_id))])
    .execute();
  const siteCode = new Map(sites.map((s) => [s.id, s.code]));
  const secret = await qrSecret(ctx.db, ctx.now);

  return labelSheetPdf(
    rows.map((r) => ({
      url: labelUrl(ctx.portalUrl, r.code, labelToken(secret, r.id)),
      code: r.code,
      name: r.name,
      siteCode: siteCode.get(r.site_id) ?? '',
    })),
    query.start,
    { title: t('labels.title'), caption: t('labels.caption') },
  );
}
