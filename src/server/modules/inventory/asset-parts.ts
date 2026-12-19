// Parts that fit an asset (PRD INV-01, DECISIONS B-03, B-61, B-62). Staff of the asset's site
// read them with the stock of that site (`parts.view`); its Admins and Managers link and
// unlink them (`parts.manage`). A work order shows its asset's links as its informational
// required parts (B-03).

import { can } from '../../../shared/domain/permissions.ts';
import { AppError } from '../../../shared/errors.ts';
import type { ListResponse } from '../../../shared/schemas/common.ts';
import type { AssetPart, SetAssetPart } from '../../../shared/schemas/inventory.ts';
import { audit, userActor } from '../../audit.ts';
import type { Db } from '../../db/connection.ts';
import { type InventoryContext, partArchived, toPartStock } from './parts.ts';

/** The asset if the user may do `action` in its site; otherwise 404. */
async function assetFor(
  ctx: InventoryContext,
  db: Db,
  id: string,
  action: 'parts.view' | 'parts.manage',
): Promise<{ id: string; site_id: string }> {
  const asset = await db
    .selectFrom('assets')
    .select(['id', 'site_id'])
    .where('id', '=', id)
    .executeTakeFirst();
  if (!asset || !can(ctx.user, action, { site_id: asset.site_id })) {
    throw new AppError('NOT_FOUND', 'Asset not found.', { id });
  }
  return asset;
}

/** The parts of each asset with their stock in the asset's site, by asset id, ordered by code. */
async function linkedPartsOf(
  db: Db,
  assets: readonly { id: string; site_id: string }[],
): Promise<Map<string, AssetPart[]>> {
  const byAsset = new Map<string, AssetPart[]>(assets.map((a) => [a.id, []]));
  if (assets.length === 0) return byAsset;
  const rows = await db
    .selectFrom('asset_parts as ap')
    .innerJoin('assets as a', 'a.id', 'ap.asset_id')
    .innerJoin('sites as st', 'st.id', 'a.site_id')
    .innerJoin('parts as p', 'p.id', 'ap.part_id')
    .innerJoin('lookups as u', 'u.id', 'p.unit_id')
    .leftJoin('part_stock as s', (join) =>
      join.onRef('s.part_id', '=', 'p.id').onRef('s.site_id', '=', 'a.site_id'),
    )
    .select([
      'ap.asset_id',
      'a.site_id',
      'st.code as site_code',
      'p.id as part_id',
      'p.code',
      'p.name',
      'p.archived_at',
      'u.code as unit_code',
      'u.label as unit_label',
      's.id as stock_id',
      's.on_hand',
      's.reorder_point',
      's.low_since',
      's.version',
      's.created_at',
      's.updated_at',
    ])
    .where(
      'ap.asset_id',
      'in',
      assets.map((a) => a.id),
    )
    .orderBy('p.code')
    .orderBy('p.id')
    .execute();
  for (const r of rows) {
    byAsset.get(r.asset_id)?.push({
      part_id: r.part_id,
      code: r.code,
      name: r.name,
      unit_code: r.unit_code,
      unit_label: r.unit_label,
      archived_at: r.archived_at?.toISOString() ?? null,
      stock:
        // A left join: all stock columns are set exactly when the part is stocked in the site.
        r.stock_id === null
          ? null
          : toPartStock({
              id: r.stock_id,
              part_id: r.part_id,
              site_id: r.site_id,
              site_code: r.site_code,
              on_hand: r.on_hand as number,
              reorder_point: r.reorder_point,
              low_since: r.low_since,
              version: r.version as number,
              created_at: r.created_at as Date,
              updated_at: r.updated_at as Date,
            }),
    });
  }
  return byAsset;
}

async function linkedParts(
  db: Db,
  asset: { id: string; site_id: string },
): Promise<ListResponse<AssetPart>> {
  const items = (await linkedPartsOf(db, [asset])).get(asset.id) ?? [];
  return { items, total: items.length };
}

/** The asset's parts, ordered by code, with their stock in the asset's site. */
export async function listAssetParts(
  ctx: InventoryContext,
  assetId: string,
): Promise<ListResponse<AssetPart>> {
  const asset = await assetFor(ctx, ctx.db, assetId, 'parts.view');
  return linkedParts(ctx.db, asset);
}

/**
 * The parts of several assets in two queries, for the offline work package (B-81, M16 load
 * test): the same items as `listAssetParts` for each asset, by asset id; an asset the user may
 * not read parts of is not found, as there.
 */
export async function listAssetPartsOf(
  ctx: InventoryContext,
  assetIds: readonly string[],
): Promise<Map<string, AssetPart[]>> {
  if (assetIds.length === 0) return new Map();
  const assets = await ctx.db
    .selectFrom('assets')
    .select(['id', 'site_id'])
    .where('id', 'in', assetIds)
    .execute();
  const byId = new Map(assets.map((a) => [a.id, a]));
  const allowed = assetIds.map((id) => {
    const asset = byId.get(id);
    if (!asset || !can(ctx.user, 'parts.view', { site_id: asset.site_id })) {
      throw new AppError('NOT_FOUND', 'Asset not found.', { id });
    }
    return asset;
  });
  return linkedPartsOf(ctx.db, allowed);
}

/**
 * Links (`linked: true`) or unlinks a part; repeating it changes nothing. Only an active part
 * can be linked; any part can be unlinked. Answers the asset's parts.
 */
export async function setAssetPart(
  ctx: InventoryContext,
  assetId: string,
  partId: string,
  input: SetAssetPart,
): Promise<ListResponse<AssetPart>> {
  return ctx.db.transaction().execute(async (trx) => {
    const asset = await assetFor(ctx, trx, assetId, 'parts.manage');
    const part = await trx
      .selectFrom('parts')
      .select(['id', 'code', 'archived_at'])
      .where('id', '=', partId)
      .forShare()
      .executeTakeFirst();
    if (!part) throw new AppError('NOT_FOUND', 'Part not found.', { id: partId });
    const event = {
      entity_type: 'asset',
      entity_id: asset.id,
      site_id: asset.site_id,
      details: { part_id: part.id, part_code: part.code },
    };
    const actor = { now: ctx.now, actor: userActor(ctx.user) };

    if (input.linked) {
      const linked = await trx
        .selectFrom('asset_parts')
        .select('part_id')
        .where('asset_id', '=', asset.id)
        .where('part_id', '=', part.id)
        .executeTakeFirst();
      if (!linked) {
        if (part.archived_at !== null) throw partArchived(part.id);
        const row = await trx
          .insertInto('asset_parts')
          .values({ asset_id: asset.id, part_id: part.id, created_at: ctx.now })
          .onConflict((oc) => oc.columns(['asset_id', 'part_id']).doNothing())
          .returning('part_id')
          .executeTakeFirst();
        if (row) await audit(trx, actor, { action: 'asset.part_link', ...event });
      }
    } else {
      const row = await trx
        .deleteFrom('asset_parts')
        .where('asset_id', '=', asset.id)
        .where('part_id', '=', part.id)
        .returning('part_id')
        .executeTakeFirst();
      if (row) await audit(trx, actor, { action: 'asset.part_unlink', ...event });
    }
    return linkedParts(trx, asset);
  });
}
