// Lookups: one global table of configurable codes per category (DECISIONS A-24, B-23).
// The code never changes after creation; archived entries keep their code reserved.

import type { Selectable } from 'kysely';
import { AppError } from '../../../shared/errors.ts';
import { newId } from '../../../shared/ids.ts';
import type { SessionUser } from '../../../shared/schemas/auth.ts';
import type { ListResponse } from '../../../shared/schemas/common.ts';
import type {
  CreateLookup,
  Lookup,
  LookupCategory,
  UpdateLookup,
} from '../../../shared/schemas/lookups.ts';
import { audit, changedFields, userActor } from '../../audit.ts';
import type { Db } from '../../db/connection.ts';
import { isUniqueViolation } from '../../db/errors.ts';
import type { LookupsTable } from '../../db/schema.ts';

export type LookupsContext = { db: Db; now: Date; user: SessionUser };

function toLookup(row: Selectable<LookupsTable>): Lookup {
  return {
    id: row.id,
    category: row.category,
    code: row.code,
    label: row.label,
    sort_order: row.sort_order,
    version: row.version,
    archived_at: row.archived_at?.toISOString() ?? null,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

/** Lookups ordered by category, sort order, code. */
export async function listLookups(
  ctx: LookupsContext,
  query: { category?: LookupCategory; include_archived: boolean; limit: number; offset: number },
): Promise<ListResponse<Lookup>> {
  let base = ctx.db.selectFrom('lookups');
  if (query.category !== undefined) base = base.where('category', '=', query.category);
  if (!query.include_archived) base = base.where('archived_at', 'is', null);

  const { total } = await base
    .select((eb) => eb.fn.countAll<number>().as('total'))
    .executeTakeFirstOrThrow();
  const rows = await base
    .selectAll()
    .orderBy('category')
    .orderBy('sort_order')
    .orderBy('code')
    .orderBy('id')
    .limit(query.limit)
    .offset(query.offset)
    .execute();
  return { items: rows.map(toLookup), total };
}

/** Creates an entry; a retry with the same op_id returns the entry it created. */
export async function createLookup(ctx: LookupsContext, input: CreateLookup): Promise<Lookup> {
  try {
    return await ctx.db.transaction().execute(async (trx) => {
      const row = await trx
        .insertInto('lookups')
        .values({
          id: newId(),
          op_id: input.op_id,
          category: input.category,
          code: input.code,
          label: input.label,
          sort_order: input.sort_order,
          created_at: ctx.now,
          updated_at: ctx.now,
        })
        .onConflict((oc) => oc.column('op_id').doNothing())
        .returningAll()
        .executeTakeFirst();
      if (!row) {
        const existing = await trx
          .selectFrom('lookups')
          .selectAll()
          .where('op_id', '=', input.op_id)
          .executeTakeFirstOrThrow();
        return toLookup(existing);
      }
      await audit(
        trx,
        { now: ctx.now, actor: userActor(ctx.user) },
        {
          action: 'lookup.create',
          entity_type: 'lookup',
          entity_id: row.id,
          details: {
            category: row.category,
            code: row.code,
            label: row.label,
            sort_order: row.sort_order,
          },
        },
      );
      return toLookup(row);
    });
  } catch (err) {
    if (isUniqueViolation(err, 'lookups_category_code_key')) {
      throw new AppError(
        'CODE_TAKEN',
        `The code ${input.code} is already used in this list (possibly by an archived entry).`,
        { category: input.category, code: input.code },
      );
    }
    throw err;
  }
}

async function lockLookup(trx: Db, id: string): Promise<Selectable<LookupsTable>> {
  const row = await trx
    .selectFrom('lookups')
    .selectAll()
    .where('id', '=', id)
    .forUpdate()
    .executeTakeFirst();
  if (!row) throw new AppError('NOT_FOUND', 'Lookup entry not found.', { id });
  return row;
}

/** Edits label or sort order; `version` must match (409 VERSION_CONFLICT otherwise). */
export async function updateLookup(
  ctx: LookupsContext,
  id: string,
  input: UpdateLookup,
): Promise<Lookup> {
  return ctx.db.transaction().execute(async (trx) => {
    const current = await lockLookup(trx, id);
    if (current.version !== input.version) {
      throw new AppError('VERSION_CONFLICT', 'The entry was changed by someone else.', {
        current: toLookup(current),
      });
    }
    const changes = changedFields(current, { label: input.label, sort_order: input.sort_order });
    if (Object.keys(changes).length === 0) return toLookup(current);

    const row = await trx
      .updateTable('lookups')
      .set({
        ...(input.label !== undefined ? { label: input.label } : {}),
        ...(input.sort_order !== undefined ? { sort_order: input.sort_order } : {}),
        version: current.version + 1,
        updated_at: ctx.now,
      })
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirstOrThrow();
    await audit(
      trx,
      { now: ctx.now, actor: userActor(ctx.user) },
      { action: 'lookup.update', entity_type: 'lookup', entity_id: id, details: { changes } },
    );
    return toLookup(row);
  });
}

/** Archives (`archived: true`) or restores an entry. Repeating it changes nothing. */
export async function setLookupArchived(
  ctx: LookupsContext,
  id: string,
  archived: boolean,
): Promise<Lookup> {
  return ctx.db.transaction().execute(async (trx) => {
    const current = await lockLookup(trx, id);
    if ((current.archived_at !== null) === archived) return toLookup(current);
    const row = await trx
      .updateTable('lookups')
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
        action: archived ? 'lookup.archive' : 'lookup.restore',
        entity_type: 'lookup',
        entity_id: id,
        details: { category: row.category, code: row.code },
      },
    );
    return toLookup(row);
  });
}
