// Assets: the per-site tree of locations, equipment and components (PRD AST-01, AST-02,
// DECISIONS B-31, B-32, B-33). Hierarchy rules are in shared/domain/assets.ts; this module
// loads what they need inside the transaction. Archived, never deleted.

import { type Selectable, sql } from 'kysely';
import {
  checkPlacement,
  type PlacementParent,
  type PlacementProblem,
  searchText,
} from '../../../shared/domain/assets.ts';
import { customFieldsSchema, type FieldDef } from '../../../shared/domain/custom-fields.ts';
import { can } from '../../../shared/domain/permissions.ts';
import { AppError } from '../../../shared/errors.ts';
import { newId } from '../../../shared/ids.ts';
import type {
  Asset,
  AssetBasic,
  AssetDetail,
  AssetKind,
  AssetListItem,
  AssetListQuery,
  AssetRef,
  AssetSort,
  AssetStatusChange,
  CreateAsset,
  UpdateAsset,
} from '../../../shared/schemas/assets.ts';
import type { SessionUser } from '../../../shared/schemas/auth.ts';
import type { ListResponse } from '../../../shared/schemas/common.ts';
import { audit, userActor } from '../../audit.ts';
import type { Db } from '../../db/connection.ts';
import { isUniqueViolation } from '../../db/errors.ts';
import type { AssetsTable } from '../../db/schema.ts';
import { likeContains } from '../../db/sql.ts';
import { siteScope } from '../../http/authorize.ts';

export type AssetsContext = { db: Db; now: Date; user: SessionUser };

type AssetRow = Selectable<AssetsTable>;

function toAsset(row: AssetRow): Asset {
  return {
    id: row.id,
    site_id: row.site_id,
    parent_id: row.parent_id,
    kind: row.kind,
    type_id: row.type_id,
    code: row.code,
    name: row.name,
    status: row.status,
    criticality_id: row.criticality_id,
    custom_fields: row.custom_fields,
    version: row.version,
    archived_at: row.archived_at?.toISOString() ?? null,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

function toBasic(row: AssetRow): AssetBasic {
  return { id: row.id, site_id: row.site_id, code: row.code, name: row.name, kind: row.kind };
}

type AssetRowWithChildren = AssetRow & { has_children: boolean };

/** Whether the asset `a` has children that are not archived. */
const hasChildren = sql<boolean>`exists (
  select 1 from assets ch where ch.parent_id = a.id and ch.archived_at is null
)`.as('has_children');

/** Requesters see code and name only (PRD §13, B-33); staff of the site see everything. */
function forUser(ctx: AssetsContext, row: AssetRowWithChildren): AssetListItem | AssetBasic {
  return can(ctx.user, 'assets.view', { site_id: row.site_id })
    ? { ...toAsset(row), has_children: row.has_children }
    : toBasic(row);
}

function invalid(path: string, message: string): AppError {
  return new AppError('VALIDATION_FAILED', 'The request is invalid.', {
    issues: [{ path, message }],
  });
}

function notFound(id: string): AppError {
  return new AppError('NOT_FOUND', 'Asset not found.', { id });
}

function codeTaken(code: string): AppError {
  return new AppError(
    'CODE_TAKEN',
    `The code ${code} is already used by another asset (possibly an archived one).`,
    { code },
  );
}

/** JSON equality that ignores key order (jsonb stores keys in its own order). */
export function sameJson(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const sorted = (o: Record<string, unknown>) =>
    JSON.stringify(
      Object.keys(o)
        .sort()
        .map((k) => [k, o[k]]),
    );
  return sorted(a) === sorted(b);
}

/** Filters of the asset list, also used by the label sheet (`id`: one asset). */
export type AssetFilters = Pick<
  AssetListQuery,
  | 'site_id'
  | 'parent_id'
  | 'kind'
  | 'type_id'
  | 'status'
  | 'criticality_id'
  | 'q'
  | 'include_archived'
> & { id?: string };

/**
 * Assets of `scope` (null: every site) matching `filters`, joined to their criticality for
 * sorting. The caller handles an empty scope (no sites: nothing to show).
 */
export function filteredAssets(db: Db, scope: readonly string[] | null, filters: AssetFilters) {
  let base = db.selectFrom('assets as a').leftJoin('lookups as c', 'c.id', 'a.criticality_id');
  if (scope !== null) base = base.where('a.site_id', 'in', scope);
  if (filters.id !== undefined) base = base.where('a.id', '=', filters.id);
  if (filters.site_id !== undefined) base = base.where('a.site_id', '=', filters.site_id);
  if (filters.parent_id === 'none') base = base.where('a.parent_id', 'is', null);
  else if (filters.parent_id !== undefined) {
    base = base.where('a.parent_id', '=', filters.parent_id);
  }
  if (filters.kind !== undefined) base = base.where('a.kind', '=', filters.kind);
  if (filters.type_id !== undefined) base = base.where('a.type_id', '=', filters.type_id);
  if (filters.status !== undefined) base = base.where('a.status', '=', filters.status);
  if (filters.criticality_id !== undefined) {
    base = base.where('a.criticality_id', '=', filters.criticality_id);
  }
  if (filters.q) base = base.where('a.search_text', 'ilike', likeContains(filters.q));
  if (!filters.include_archived) base = base.where('a.archived_at', 'is', null);
  return base;
}

/** All asset columns in the list order (B-34), ending in `id` for stable paging. */
export function orderedAssets(base: ReturnType<typeof filteredAssets>, sort: AssetSort) {
  const desc = sort.startsWith('-');
  let ordered = base.selectAll('a');
  if (sort.endsWith('criticality')) {
    // By the lookup's sort order; assets without a criticality come last either way.
    ordered = ordered.orderBy('c.sort_order', (ob) => (desc ? ob.desc() : ob.asc()).nullsLast());
  } else if (sort.endsWith('name')) {
    ordered = ordered.orderBy('a.name', desc ? 'desc' : 'asc');
  }
  return ordered.orderBy('a.code', sort === '-code' ? 'desc' : 'asc').orderBy('a.id');
}

/** Assets of the user's sites, ordered per `sort`; staff get full records, requesters basic. */
export async function listAssets(
  ctx: AssetsContext,
  query: AssetListQuery,
): Promise<ListResponse<AssetListItem | AssetBasic>> {
  const scope = siteScope(ctx.user);
  if (scope !== null && scope.length === 0) return { items: [], total: 0 };

  const base = filteredAssets(ctx.db, scope, query);
  const { total } = await base
    .select((eb) => eb.fn.countAll<number>().as('total'))
    .executeTakeFirstOrThrow();
  const rows = await orderedAssets(base, query.sort)
    .select(hasChildren)
    .limit(query.limit)
    .offset(query.offset)
    .execute();
  return { items: rows.map((row) => forUser(ctx, row)), total };
}

/**
 * Code and name of the ancestors of each asset of `ids`, from the top of the site down to its
 * parent, by asset id.
 */
async function ancestorRefsOf(db: Db, ids: readonly string[]): Promise<Map<string, AssetRef[]>> {
  // The depth limit only guards against a cycle, which the hierarchy rules never allow.
  const { rows } = await sql<AssetRef & { start_id: string }>`
    with recursive up (start_id, id, parent_id, depth) as (
      select id, id, parent_id, 0 from assets where id in (${sql.join(ids)})
      union all
      select up.start_id, a.id, a.parent_id, up.depth + 1 from assets a
      join up on a.id = up.parent_id
      where up.depth < 100
    )
    select up.start_id, a.id, a.code, a.name from up join assets a on a.id = up.id
    where up.depth > 0
    order by up.start_id, up.depth desc
  `.execute(db);
  const byAsset = new Map<string, AssetRef[]>(ids.map((id) => [id, []]));
  for (const { start_id, ...ref } of rows) byAsset.get(start_id)?.push(ref);
  return byAsset;
}

/** One asset; an asset of a site the user does not have is reported as not found. */
export async function getAsset(ctx: AssetsContext, id: string): Promise<AssetDetail | AssetBasic> {
  const row = await ctx.db
    .selectFrom('assets as a')
    .selectAll('a')
    .select(hasChildren)
    .where('a.id', '=', id)
    .executeTakeFirst();
  if (!row || !can(ctx.user, 'assets.view_basic', { site_id: row.site_id })) throw notFound(id);
  const asset = forUser(ctx, row);
  if (!('has_children' in asset)) return asset;
  return { ...asset, ancestors: (await ancestorRefsOf(ctx.db, [id])).get(id) ?? [] };
}

/**
 * Several assets in two queries, for the offline work package (B-81, M16 load test): the same
 * answer as `getAsset` for each, in the order of `ids` (an asset the user may not see is not
 * found, as there).
 */
export async function getAssetsOf(
  ctx: AssetsContext,
  ids: readonly string[],
): Promise<Array<AssetDetail | AssetBasic>> {
  if (ids.length === 0) return [];
  const rows = await ctx.db
    .selectFrom('assets as a')
    .selectAll('a')
    .select(hasChildren)
    .where('a.id', 'in', ids)
    .execute();
  const byId = new Map(rows.map((row) => [row.id, row]));
  const ancestors = await ancestorRefsOf(ctx.db, ids);
  return ids.map((id) => {
    const row = byId.get(id);
    if (!row || !can(ctx.user, 'assets.view_basic', { site_id: row.site_id })) throw notFound(id);
    const asset = forUser(ctx, row);
    if (!('has_children' in asset)) return asset;
    return { ...asset, ancestors: ancestors.get(id) ?? [] };
  });
}

/** Field definitions of the asset's type; a newly chosen type must be active. */
async function typeFields(trx: Db, typeId: string | null, allowArchived: boolean) {
  if (typeId === null) return [];
  let q = trx.selectFrom('asset_types').select('field_defs').where('id', '=', typeId);
  if (!allowArchived) q = q.where('archived_at', 'is', null);
  const row = await q.executeTakeFirst();
  if (!row) throw invalid('type_id', 'must be an active asset type');
  return row.field_defs as FieldDef[];
}

/** A newly chosen criticality must be an active `criticality` lookup (AST-06, B-34). */
async function checkCriticality(trx: Db, id: string | null): Promise<void> {
  if (id === null) return;
  const row = await trx
    .selectFrom('lookups')
    .select('id')
    .where('id', '=', id)
    .where('category', '=', 'criticality')
    .where('archived_at', 'is', null)
    .executeTakeFirst();
  if (!row) throw invalid('criticality_id', 'must be an active criticality');
}

/** Validates custom field values against the type (B-32); returns the values to store. */
function checkCustomFields(defs: FieldDef[], values: Record<string, unknown>) {
  const result = customFieldsSchema(defs).safeParse(values);
  if (!result.success) {
    throw new AppError('VALIDATION_FAILED', 'The request is invalid.', {
      issues: result.error.issues.map((i) => ({
        path: ['custom_fields', ...i.path].join('.'),
        message: i.message,
      })),
    });
  }
  return result.data;
}

const KIND_ORDER_MESSAGE: Record<AssetKind, string> = {
  location: 'a location must be at the top or under a location',
  equipment: 'equipment must be at the top, under a location or under equipment',
  component: 'a component must be under equipment or a component',
};

/** The field and message for a refused placement (also used by the CSV import). */
export function placementIssue(
  problem: PlacementProblem,
  kind: AssetKind,
): { field: 'parent_id' | 'kind'; message: string } {
  switch (problem) {
    case 'PARENT_OTHER_SITE':
      return { field: 'parent_id', message: 'must be in the same site' };
    case 'PARENT_ARCHIVED':
      return { field: 'parent_id', message: 'must not be archived' };
    case 'CYCLE':
      return {
        field: 'parent_id',
        message: 'cannot be the asset itself or one of its descendants',
      };
    case 'KIND_ORDER':
      return { field: 'parent_id', message: KIND_ORDER_MESSAGE[kind] };
    case 'CHILD_KIND_ORDER':
      return { field: 'kind', message: 'its children cannot sit under this kind' };
  }
}

function placementError(problem: PlacementProblem, kind: AssetKind): AppError {
  const { field, message } = placementIssue(problem, kind);
  return invalid(field, message);
}

async function loadParent(trx: Db, parentId: string | null): Promise<PlacementParent> {
  if (parentId === null) return null;
  const row = await trx
    .selectFrom('assets')
    .select(['id', 'site_id', 'kind', 'archived_at'])
    .where('id', '=', parentId)
    .executeTakeFirst();
  if (!row) throw invalid('parent_id', 'does not exist');
  return { id: row.id, site_id: row.site_id, kind: row.kind, archived: row.archived_at !== null };
}

/** Ids of the ancestors of `id` (itself excluded), walking up the tree in SQL. */
async function ancestorIds(trx: Db, id: string): Promise<string[]> {
  const { rows } = await sql<{ id: string }>`
    with recursive up (id, parent_id) as (
      select id, parent_id from assets where id = ${id}
      union
      select a.id, a.parent_id from assets a join up on a.id = up.parent_id
    )
    select id from up where id <> ${id}
  `.execute(trx);
  return rows.map((r) => r.id);
}

/** Kinds of the active children of `id`. */
async function activeChildKinds(trx: Db, id: string): Promise<AssetKind[]> {
  const rows = await trx
    .selectFrom('assets')
    .select('kind')
    .where('parent_id', '=', id)
    .where('archived_at', 'is', null)
    .execute();
  return rows.map((r) => r.kind);
}

async function checkHierarchy(
  trx: Db,
  asset: { id: string; site_id: string; kind: AssetKind },
  parentId: string | null,
  childKinds: AssetKind[],
): Promise<void> {
  const parent = await loadParent(trx, parentId);
  const parentAncestorIds = parent ? await ancestorIds(trx, parent.id) : [];
  const problem = checkPlacement({ asset, parent, parentAncestorIds, childKinds });
  if (problem !== null) throw placementError(problem, asset.kind);
}

/** Creates an asset; a retry with the same op_id returns the asset it created. */
export async function createAsset(ctx: AssetsContext, input: CreateAsset): Promise<Asset> {
  if (!can(ctx.user, 'assets.manage', { site_id: input.site_id })) {
    throw new AppError('FORBIDDEN', 'You are not allowed to do this.', { action: 'assets.manage' });
  }
  try {
    return await ctx.db.transaction().execute(async (trx) => {
      const existing = await trx
        .selectFrom('assets')
        .selectAll()
        .where('op_id', '=', input.op_id)
        .executeTakeFirst();
      if (existing) return toAsset(existing);

      const site = await trx
        .selectFrom('sites')
        .select('id')
        .where('id', '=', input.site_id)
        .where('archived_at', 'is', null)
        .executeTakeFirst();
      if (!site) throw invalid('site_id', 'must be an active site');
      const id = newId();
      await checkHierarchy(
        trx,
        { id, site_id: input.site_id, kind: input.kind },
        input.parent_id,
        [],
      );
      await checkCriticality(trx, input.criticality_id);
      const defs = await typeFields(trx, input.type_id, false);
      const customFields = checkCustomFields(defs, input.custom_fields);

      const row = await trx
        .insertInto('assets')
        .values({
          id,
          op_id: input.op_id,
          site_id: input.site_id,
          parent_id: input.parent_id,
          kind: input.kind,
          type_id: input.type_id,
          criticality_id: input.criticality_id,
          code: input.code,
          name: input.name,
          custom_fields: JSON.stringify(customFields),
          search_text: searchText(input.code, input.name, customFields),
          created_at: ctx.now,
          updated_at: ctx.now,
        })
        .onConflict((oc) => oc.column('op_id').doNothing())
        .returningAll()
        .executeTakeFirst();
      if (!row) {
        // A concurrent retry with the same op_id won the insert.
        const winner = await trx
          .selectFrom('assets')
          .selectAll()
          .where('op_id', '=', input.op_id)
          .executeTakeFirstOrThrow();
        return toAsset(winner);
      }
      await audit(
        trx,
        { now: ctx.now, actor: userActor(ctx.user) },
        {
          action: 'asset.create',
          entity_type: 'asset',
          entity_id: row.id,
          site_id: row.site_id,
          details: {
            code: row.code,
            name: row.name,
            kind: row.kind,
            parent_id: row.parent_id,
            type_id: row.type_id,
            criticality_id: row.criticality_id,
            custom_fields: customFields,
          },
        },
      );
      return toAsset(row);
    });
  } catch (err) {
    if (isUniqueViolation(err, 'assets_code_key')) throw codeTaken(input.code);
    throw err;
  }
}

/** Locks an asset the user may manage; others are reported as not found. */
async function lockManaged(ctx: AssetsContext, trx: Db, id: string): Promise<AssetRow> {
  const row = await trx
    .selectFrom('assets')
    .selectAll()
    .where('id', '=', id)
    .forUpdate()
    .executeTakeFirst();
  if (!row || !can(ctx.user, 'assets.manage', { site_id: row.site_id })) throw notFound(id);
  return row;
}

/** Edits code, name, kind, parent, type, criticality or custom fields; `version` must match. */
export async function updateAsset(
  ctx: AssetsContext,
  id: string,
  input: UpdateAsset,
): Promise<Asset> {
  try {
    return await ctx.db.transaction().execute(async (trx) => {
      const current = await lockManaged(ctx, trx, id);
      if (current.version !== input.version) {
        throw new AppError('VERSION_CONFLICT', 'The asset was changed by someone else.', {
          current: toAsset(current),
        });
      }
      const next = {
        code: input.code ?? current.code,
        name: input.name ?? current.name,
        kind: input.kind ?? current.kind,
        parent_id: input.parent_id !== undefined ? input.parent_id : current.parent_id,
        type_id: input.type_id !== undefined ? input.type_id : current.type_id,
        criticality_id:
          input.criticality_id !== undefined ? input.criticality_id : current.criticality_id,
      };
      if (next.criticality_id !== current.criticality_id) {
        await checkCriticality(trx, next.criticality_id);
      }
      if (next.kind !== current.kind || next.parent_id !== current.parent_id) {
        await checkHierarchy(
          trx,
          { id, site_id: current.site_id, kind: next.kind },
          next.parent_id,
          await activeChildKinds(trx, id),
        );
      }
      let customFields = current.custom_fields;
      const typeChanged = next.type_id !== current.type_id;
      if (typeChanged || input.custom_fields !== undefined) {
        const defs = await typeFields(trx, next.type_id, !typeChanged);
        customFields = checkCustomFields(defs, input.custom_fields ?? current.custom_fields);
      }

      const changes: Record<string, { from: unknown; to: unknown }> = {};
      for (const key of [
        'code',
        'name',
        'kind',
        'parent_id',
        'type_id',
        'criticality_id',
      ] as const) {
        if (next[key] !== current[key]) changes[key] = { from: current[key], to: next[key] };
      }
      if (!sameJson(customFields, current.custom_fields)) {
        changes.custom_fields = { from: current.custom_fields, to: customFields };
      }
      if (Object.keys(changes).length === 0) return toAsset(current);

      const row = await trx
        .updateTable('assets')
        .set({
          ...next,
          custom_fields: JSON.stringify(customFields),
          search_text: searchText(next.code, next.name, customFields),
          version: current.version + 1,
          updated_at: ctx.now,
        })
        .where('id', '=', id)
        .returningAll()
        .executeTakeFirstOrThrow();
      await audit(
        trx,
        { now: ctx.now, actor: userActor(ctx.user) },
        {
          action: 'asset.update',
          entity_type: 'asset',
          entity_id: id,
          site_id: row.site_id,
          details: { changes },
        },
      );
      return toAsset(row);
    });
  } catch (err) {
    if (isUniqueViolation(err, 'assets_code_key')) throw codeTaken(input.code ?? '');
    throw err;
  }
}

/**
 * Archives (`archived: true`) or restores an asset. Repeating it changes nothing. An asset
 * with active children cannot be archived, and one under an archived parent cannot be
 * restored (B-33): nothing is archived or restored in cascade.
 */
export async function setAssetArchived(
  ctx: AssetsContext,
  id: string,
  archived: boolean,
): Promise<Asset> {
  return ctx.db.transaction().execute(async (trx) => {
    const current = await lockManaged(ctx, trx, id);
    if ((current.archived_at !== null) === archived) return toAsset(current);

    if (archived) {
      const children = (await activeChildKinds(trx, id)).length;
      if (children > 0) {
        throw new AppError(
          'HAS_ACTIVE_CHILDREN',
          'Archive or move the assets below this one first.',
          { children },
        );
      }
    } else {
      const parent = await loadParent(trx, current.parent_id);
      const problem = checkPlacement({
        asset: { id, site_id: current.site_id, kind: current.kind },
        parent,
        parentAncestorIds: [],
        childKinds: [],
      });
      if (problem === 'PARENT_ARCHIVED') {
        throw new AppError('PARENT_ARCHIVED', 'Restore the asset above this one first.', {
          parent_id: current.parent_id,
        });
      }
      if (problem !== null) throw placementError(problem, current.kind);
    }

    const row = await trx
      .updateTable('assets')
      .set({
        archived_at: archived ? ctx.now : null,
        version: current.version + 1,
        updated_at: ctx.now,
      })
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirstOrThrow();
    await audit(
      trx,
      { now: ctx.now, actor: userActor(ctx.user) },
      {
        action: archived ? 'asset.archive' : 'asset.restore',
        entity_type: 'asset',
        entity_id: id,
        site_id: row.site_id,
        details: { code: row.code },
      },
    );
    return toAsset(row);
  });
}

/**
 * Sets the status (AST-03, B-34). Setting the status the asset already has changes nothing and
 * ignores `version`, so a retried command never conflicts or writes a second audit event.
 */
export async function setAssetStatus(
  ctx: AssetsContext,
  id: string,
  input: AssetStatusChange,
): Promise<Asset> {
  return ctx.db.transaction().execute(async (trx) => {
    const current = await lockManaged(ctx, trx, id);
    if (current.status === input.status) return toAsset(current);
    if (current.version !== input.version) {
      throw new AppError('VERSION_CONFLICT', 'The asset was changed by someone else.', {
        current: toAsset(current),
      });
    }
    const row = await trx
      .updateTable('assets')
      .set({ status: input.status, version: current.version + 1, updated_at: ctx.now })
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirstOrThrow();
    await audit(
      trx,
      { now: ctx.now, actor: userActor(ctx.user) },
      {
        action: 'asset.status',
        entity_type: 'asset',
        entity_id: id,
        site_id: row.site_id,
        details: { code: row.code, from: current.status, to: row.status, note: input.note },
      },
    );
    return toAsset(row);
  });
}
