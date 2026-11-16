// PM templates: global, reusable task content with checklist steps and estimated minutes
// (PRD PM-03, DECISIONS B-55, B-56). Generated work copies the checklist, so editing or
// archiving a template never changes existing work orders.

import type { Selectable } from 'kysely';
import { AppError } from '../../../shared/errors.ts';
import { newId } from '../../../shared/ids.ts';
import type { SessionUser } from '../../../shared/schemas/auth.ts';
import type { ListResponse } from '../../../shared/schemas/common.ts';
import type {
  CreatePmTemplate,
  PmTemplate,
  PmTemplateStep,
  UpdatePmTemplate,
} from '../../../shared/schemas/pm.ts';
import { audit, userActor } from '../../audit.ts';
import type { Db } from '../../db/connection.ts';
import { isUniqueViolation } from '../../db/errors.ts';
import type { PmTemplatesTable } from '../../db/schema.ts';
import { likeContains } from '../../db/sql.ts';

export type PmTemplatesContext = { db: Db; now: Date; user: SessionUser };

/** jsonb reorders object keys; put them back in the documented order. */
function readChecklist(value: unknown[]): PmTemplateStep[] {
  return (value as PmTemplateStep[]).map((s) => ({ label: s.label, is_required: s.is_required }));
}

function toPmTemplate(row: Selectable<PmTemplatesTable>): PmTemplate {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    checklist: readChecklist(row.checklist),
    estimated_minutes: row.estimated_minutes,
    version: row.version,
    archived_at: row.archived_at?.toISOString() ?? null,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

function nameTaken(name: string): AppError {
  return new AppError(
    'NAME_TAKEN',
    `The name ${name} is already used by another PM template (possibly an archived one).`,
    { name },
  );
}

/** Templates ordered by name; `q` searches the name. */
export async function listPmTemplates(
  ctx: PmTemplatesContext,
  query: { q?: string; include_archived: boolean; limit: number; offset: number },
): Promise<ListResponse<PmTemplate>> {
  let base = ctx.db.selectFrom('pm_templates');
  if (!query.include_archived) base = base.where('archived_at', 'is', null);
  if (query.q) base = base.where('name', 'ilike', likeContains(query.q));
  const { total } = await base
    .select((eb) => eb.fn.countAll<number>().as('total'))
    .executeTakeFirstOrThrow();
  const rows = await base
    .selectAll()
    .orderBy('name')
    .orderBy('id')
    .limit(query.limit)
    .offset(query.offset)
    .execute();
  return { items: rows.map(toPmTemplate), total };
}

export async function getPmTemplate(ctx: PmTemplatesContext, id: string): Promise<PmTemplate> {
  const row = await ctx.db
    .selectFrom('pm_templates')
    .selectAll()
    .where('id', '=', id)
    .executeTakeFirst();
  if (!row) throw new AppError('NOT_FOUND', 'PM template not found.', { id });
  return toPmTemplate(row);
}

/** Creates a template; a retry with the same op_id returns the template it created. */
export async function createPmTemplate(
  ctx: PmTemplatesContext,
  input: CreatePmTemplate,
): Promise<PmTemplate> {
  try {
    return await ctx.db.transaction().execute(async (trx) => {
      const existing = await trx
        .selectFrom('pm_templates')
        .selectAll()
        .where('op_id', '=', input.op_id)
        .executeTakeFirst();
      if (existing) return toPmTemplate(existing);
      const row = await trx
        .insertInto('pm_templates')
        .values({
          id: newId(),
          op_id: input.op_id,
          name: input.name,
          description: input.description,
          checklist: JSON.stringify(input.checklist),
          estimated_minutes: input.estimated_minutes,
          created_at: ctx.now,
          updated_at: ctx.now,
        })
        .onConflict((oc) => oc.column('op_id').doNothing())
        .returningAll()
        .executeTakeFirst();
      if (!row) {
        // A concurrent retry with the same op_id won the insert.
        const winner = await trx
          .selectFrom('pm_templates')
          .selectAll()
          .where('op_id', '=', input.op_id)
          .executeTakeFirstOrThrow();
        return toPmTemplate(winner);
      }
      await audit(
        trx,
        { now: ctx.now, actor: userActor(ctx.user) },
        {
          action: 'pm_template.create',
          entity_type: 'pm_template',
          entity_id: row.id,
          details: {
            name: input.name,
            description: input.description,
            checklist: input.checklist,
            estimated_minutes: input.estimated_minutes,
          },
        },
      );
      return toPmTemplate(row);
    });
  } catch (err) {
    if (isUniqueViolation(err, 'pm_templates_name_key')) throw nameTaken(input.name);
    throw err;
  }
}

async function lockPmTemplate(trx: Db, id: string): Promise<Selectable<PmTemplatesTable>> {
  const row = await trx
    .selectFrom('pm_templates')
    .selectAll()
    .where('id', '=', id)
    .forUpdate()
    .executeTakeFirst();
  if (!row) throw new AppError('NOT_FOUND', 'PM template not found.', { id });
  return row;
}

/** Edits name, description, checklist or estimated minutes; `version` must match. */
export async function updatePmTemplate(
  ctx: PmTemplatesContext,
  id: string,
  input: UpdatePmTemplate,
): Promise<PmTemplate> {
  try {
    return await ctx.db.transaction().execute(async (trx) => {
      const current = await lockPmTemplate(trx, id);
      if (current.version !== input.version) {
        throw new AppError('VERSION_CONFLICT', 'The PM template was changed by someone else.', {
          current: toPmTemplate(current),
        });
      }
      const before = toPmTemplate(current);
      const changes: Record<string, { from: unknown; to: unknown }> = {};
      if (input.name !== undefined && input.name !== before.name) {
        changes.name = { from: before.name, to: input.name };
      }
      if (input.description !== undefined && input.description !== before.description) {
        changes.description = { from: before.description, to: input.description };
      }
      if (
        input.checklist !== undefined &&
        JSON.stringify(input.checklist) !== JSON.stringify(before.checklist)
      ) {
        changes.checklist = { from: before.checklist, to: input.checklist };
      }
      if (
        input.estimated_minutes !== undefined &&
        input.estimated_minutes !== before.estimated_minutes
      ) {
        changes.estimated_minutes = {
          from: before.estimated_minutes,
          to: input.estimated_minutes,
        };
      }
      if (Object.keys(changes).length === 0) return before;

      const row = await trx
        .updateTable('pm_templates')
        .set({
          ...(changes.name ? { name: input.name } : {}),
          ...(changes.description ? { description: input.description } : {}),
          ...(changes.checklist ? { checklist: JSON.stringify(input.checklist) } : {}),
          ...(changes.estimated_minutes ? { estimated_minutes: input.estimated_minutes } : {}),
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
          action: 'pm_template.update',
          entity_type: 'pm_template',
          entity_id: id,
          details: { changes },
        },
      );
      return toPmTemplate(row);
    });
  } catch (err) {
    if (isUniqueViolation(err, 'pm_templates_name_key')) throw nameTaken(input.name ?? '');
    throw err;
  }
}

/**
 * Archives (`archived: true`) or restores a template. Repeating it changes nothing. A template
 * used by an active schedule cannot be archived (B-56): the schedule would keep generating
 * work from it.
 */
export async function setPmTemplateArchived(
  ctx: PmTemplatesContext,
  id: string,
  archived: boolean,
): Promise<PmTemplate> {
  return ctx.db.transaction().execute(async (trx) => {
    const current = await lockPmTemplate(trx, id);
    if ((current.archived_at !== null) === archived) return toPmTemplate(current);
    if (archived) {
      const { count } = await trx
        .selectFrom('pm_schedules')
        .select((eb) => eb.fn.countAll<number>().as('count'))
        .where('template_id', '=', id)
        .where('archived_at', 'is', null)
        .executeTakeFirstOrThrow();
      if (count > 0) {
        throw new AppError(
          'TEMPLATE_IN_USE',
          'Active PM schedules use this template. Archive them or give them another template first.',
          { schedule_count: count },
        );
      }
    }
    const row = await trx
      .updateTable('pm_templates')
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
        action: archived ? 'pm_template.archive' : 'pm_template.restore',
        entity_type: 'pm_template',
        entity_id: id,
        details: { name: row.name },
      },
    );
    return toPmTemplate(row);
  });
}
