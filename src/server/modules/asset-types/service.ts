// Asset types: global classifications with custom field definitions (PRD AST-02,
// DECISIONS A-24, B-30, B-31, B-32). The code never changes; archived types keep it reserved.

import { type Selectable, sql } from 'kysely';
import { type FieldDef, fieldDefsChange } from '../../../shared/domain/custom-fields.ts';
import { AppError } from '../../../shared/errors.ts';
import { newId } from '../../../shared/ids.ts';
import type {
  AssetType,
  CreateAssetType,
  UpdateAssetType,
} from '../../../shared/schemas/asset-types.ts';
import type { SessionUser } from '../../../shared/schemas/auth.ts';
import type { ListResponse } from '../../../shared/schemas/common.ts';
import { audit, userActor } from '../../audit.ts';
import type { Db } from '../../db/connection.ts';
import { isUniqueViolation } from '../../db/errors.ts';
import type { AssetTypesTable } from '../../db/schema.ts';
import { likeContains } from '../../db/sql.ts';

export type AssetTypesContext = { db: Db; now: Date; user: SessionUser };

/**
 * jsonb stores object keys in its own order; put them back in the documented order so
 * responses, exports and change detection are stable. Written only through fieldDefsSchema.
 */
function readFieldDefs(value: unknown[]): FieldDef[] {
  return (value as FieldDef[]).map((d) => ({
    key: d.key,
    label: d.label,
    type: d.type,
    required: d.required,
    ...(d.options !== undefined ? { options: d.options } : {}),
  }));
}

function toAssetType(row: Selectable<AssetTypesTable>): AssetType {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    field_defs: readFieldDefs(row.field_defs),
    default_work_category_id: row.default_work_category_id,
    version: row.version,
    archived_at: row.archived_at?.toISOString() ?? null,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

/** Asset types ordered by name, code; `q` searches code and name. */
export async function listAssetTypes(
  ctx: AssetTypesContext,
  query: { q?: string; include_archived: boolean; limit: number; offset: number },
): Promise<ListResponse<AssetType>> {
  let base = ctx.db.selectFrom('asset_types');
  if (!query.include_archived) base = base.where('archived_at', 'is', null);
  if (query.q) {
    const pattern = likeContains(query.q);
    base = base.where((eb) => eb.or([eb('code', 'ilike', pattern), eb('name', 'ilike', pattern)]));
  }
  const { total } = await base
    .select((eb) => eb.fn.countAll<number>().as('total'))
    .executeTakeFirstOrThrow();
  const rows = await base
    .selectAll()
    .orderBy('name')
    .orderBy('code')
    .orderBy('id')
    .limit(query.limit)
    .offset(query.offset)
    .execute();
  return { items: rows.map(toAssetType), total };
}

export async function getAssetType(ctx: AssetTypesContext, id: string): Promise<AssetType> {
  const row = await ctx.db
    .selectFrom('asset_types')
    .selectAll()
    .where('id', '=', id)
    .executeTakeFirst();
  if (!row) throw new AppError('NOT_FOUND', 'Asset type not found.', { id });
  return toAssetType(row);
}

/** Codes of work category lookups by id, for exports. */
export async function workCategoryCodes(ctx: Pick<AssetTypesContext, 'db'>) {
  const rows = await ctx.db
    .selectFrom('lookups')
    .select(['id', 'code'])
    .where('category', '=', 'work_category')
    .execute();
  return new Map(rows.map((r) => [r.id, r.code]));
}

function invalid(path: string, message: string): AppError {
  return new AppError('VALIDATION_FAILED', 'The request is invalid.', {
    issues: [{ path, message }],
  });
}

/** A newly chosen default category must be an active `work_category` lookup (B-30). */
async function checkWorkCategory(trx: Db, id: string | null): Promise<void> {
  if (id === null) return;
  const row = await trx
    .selectFrom('lookups')
    .select('id')
    .where('id', '=', id)
    .where('category', '=', 'work_category')
    .where('archived_at', 'is', null)
    .executeTakeFirst();
  if (!row) throw invalid('default_work_category_id', 'must be an active work category');
}

/** Creates a type; a retry with the same op_id returns the type it created. */
export async function createAssetType(
  ctx: AssetTypesContext,
  input: CreateAssetType,
): Promise<AssetType> {
  try {
    return await ctx.db.transaction().execute(async (trx) => {
      const existing = await trx
        .selectFrom('asset_types')
        .selectAll()
        .where('op_id', '=', input.op_id)
        .executeTakeFirst();
      if (existing) return toAssetType(existing);
      await checkWorkCategory(trx, input.default_work_category_id);
      const row = await trx
        .insertInto('asset_types')
        .values({
          id: newId(),
          op_id: input.op_id,
          code: input.code,
          name: input.name,
          field_defs: JSON.stringify(input.field_defs),
          default_work_category_id: input.default_work_category_id,
          created_at: ctx.now,
          updated_at: ctx.now,
        })
        .onConflict((oc) => oc.column('op_id').doNothing())
        .returningAll()
        .executeTakeFirst();
      if (!row) {
        // A concurrent retry with the same op_id won the insert.
        const winner = await trx
          .selectFrom('asset_types')
          .selectAll()
          .where('op_id', '=', input.op_id)
          .executeTakeFirstOrThrow();
        return toAssetType(winner);
      }
      await audit(
        trx,
        { now: ctx.now, actor: userActor(ctx.user) },
        {
          action: 'asset_type.create',
          entity_type: 'asset_type',
          entity_id: row.id,
          details: {
            code: row.code,
            name: row.name,
            field_defs: input.field_defs,
            default_work_category_id: row.default_work_category_id,
          },
        },
      );
      return toAssetType(row);
    });
  } catch (err) {
    if (isUniqueViolation(err, 'asset_types_code_key')) {
      throw new AppError(
        'CODE_TAKEN',
        `The code ${input.code} is already used by another asset type (possibly an archived one).`,
        { code: input.code },
      );
    }
    throw err;
  }
}

async function lockAssetType(trx: Db, id: string): Promise<Selectable<AssetTypesTable>> {
  const row = await trx
    .selectFrom('asset_types')
    .selectAll()
    .where('id', '=', id)
    .forUpdate()
    .executeTakeFirst();
  if (!row) throw new AppError('NOT_FOUND', 'Asset type not found.', { id });
  return row;
}

/**
 * Refuses an edit of the field definitions that changes a field's type, or that removes a
 * field or select option some asset of this type (archived included) still has a value for
 * (DECISIONS B-32).
 */
async function checkFieldDefsEdit(
  trx: Db,
  typeId: string,
  before: FieldDef[],
  after: FieldDef[],
): Promise<void> {
  const change = fieldDefsChange(before, after);
  const [retyped] = change.retyped_fields;
  if (retyped !== undefined) {
    const index = after.findIndex((d) => d.key === retyped);
    throw invalid(`field_defs.${index}.type`, 'cannot change once the field is saved');
  }

  const fields: string[] = [];
  for (const key of change.removed_fields) {
    const used = await trx
      .selectFrom('assets')
      .select('id')
      .where('type_id', '=', typeId)
      .where(sql<boolean>`custom_fields ? ${key}`)
      .limit(1)
      .executeTakeFirst();
    if (used) fields.push(key);
  }
  const options: { key: string; option: string }[] = [];
  for (const removed of change.removed_options) {
    const used = await trx
      .selectFrom('assets')
      .select('id')
      .where('type_id', '=', typeId)
      .where(sql<boolean>`custom_fields ->> ${removed.key} = ${removed.option}`)
      .limit(1)
      .executeTakeFirst();
    if (used) options.push(removed);
  }
  if (fields.length > 0 || options.length > 0) {
    throw new AppError(
      'FIELD_IN_USE',
      'Some assets of this type still have values for the fields or options being removed.',
      { fields, options },
    );
  }
}

/** Edits name, fields or default category; `version` must match (409 otherwise). */
export async function updateAssetType(
  ctx: AssetTypesContext,
  id: string,
  input: UpdateAssetType,
): Promise<AssetType> {
  return ctx.db.transaction().execute(async (trx) => {
    const current = await lockAssetType(trx, id);
    if (current.version !== input.version) {
      throw new AppError('VERSION_CONFLICT', 'The asset type was changed by someone else.', {
        current: toAssetType(current),
      });
    }
    const before = toAssetType(current);
    const changes: Record<string, { from: unknown; to: unknown }> = {};
    if (input.name !== undefined && input.name !== before.name) {
      changes.name = { from: before.name, to: input.name };
    }
    if (
      input.field_defs !== undefined &&
      JSON.stringify(input.field_defs) !== JSON.stringify(before.field_defs)
    ) {
      await checkFieldDefsEdit(trx, id, before.field_defs, input.field_defs);
      changes.field_defs = { from: before.field_defs, to: input.field_defs };
    }
    if (
      input.default_work_category_id !== undefined &&
      input.default_work_category_id !== before.default_work_category_id
    ) {
      await checkWorkCategory(trx, input.default_work_category_id);
      changes.default_work_category_id = {
        from: before.default_work_category_id,
        to: input.default_work_category_id,
      };
    }
    if (Object.keys(changes).length === 0) return before;

    const row = await trx
      .updateTable('asset_types')
      .set({
        ...(changes.name ? { name: input.name } : {}),
        ...(changes.field_defs ? { field_defs: JSON.stringify(input.field_defs) } : {}),
        ...(changes.default_work_category_id
          ? { default_work_category_id: input.default_work_category_id }
          : {}),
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
        action: 'asset_type.update',
        entity_type: 'asset_type',
        entity_id: id,
        details: { changes },
      },
    );
    return toAssetType(row);
  });
}

/** Archives (`archived: true`) or restores a type. Repeating it changes nothing. */
export async function setAssetTypeArchived(
  ctx: AssetTypesContext,
  id: string,
  archived: boolean,
): Promise<AssetType> {
  return ctx.db.transaction().execute(async (trx) => {
    const current = await lockAssetType(trx, id);
    if ((current.archived_at !== null) === archived) return toAssetType(current);
    const row = await trx
      .updateTable('asset_types')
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
        action: archived ? 'asset_type.archive' : 'asset_type.restore',
        entity_type: 'asset_type',
        entity_id: id,
        details: { code: row.code },
      },
    );
    return toAssetType(row);
  });
}
