// Sites CSV import (PRD PLT-04, DECISIONS B-26): columns code, name, time_zone. A code that
// exists updates that site (archived sites stay archived); a new code creates one.

import { sql } from 'kysely';
import { z } from 'zod';
import { newId } from '../../../shared/ids.ts';
import { codeSchema, textSchema, timeZoneSchema } from '../../../shared/schemas/common.ts';
import { audit, changedFields, userActor } from '../../audit.ts';
import type { Importer } from '../../import/framework.ts';

export const SITE_COLUMNS = ['code', 'name', 'time_zone'] as const;

const rowSchema = z.object({ code: codeSchema, name: textSchema(), time_zone: timeZoneSchema });
type SiteRow = z.infer<typeof rowSchema>;

type Existing = { id: string; version: number; name: string; time_zone: string } | null;

export const sitesImporter: Importer<SiteRow, Existing, null> = {
  required: SITE_COLUMNS,
  optional: [],
  rowSchema,
  key: (row) => row.code,
  keyColumn: 'code',
  lock: async (trx) => {
    await sql`lock table sites in share row exclusive mode`.execute(trx);
  },
  plan: async (trx, _ctx, rows) => {
    const codes = rows.map((r) => r.data.code);
    const existing =
      codes.length === 0
        ? []
        : await trx
            .selectFrom('sites')
            .select(['id', 'code', 'version', 'name', 'time_zone'])
            .where('code', 'in', codes)
            .execute();
    const byCode = new Map(existing.map((s) => [s.code, s]));
    return rows.map(({ row, data }) => {
      const site = byCode.get(data.code) ?? null;
      if (!site) return { row, data, action: 'create' as const, extra: null };
      const same = site.name === data.name && site.time_zone === data.time_zone;
      return {
        row,
        data,
        action: same ? ('unchanged' as const) : ('update' as const),
        extra: site,
      };
    });
  },
  apply: async (trx, ctx, rows) => {
    const actor = { now: ctx.now, actor: userActor(ctx.user) };
    for (const { data, extra } of rows) {
      if (extra === null) {
        const id = newId();
        await trx
          .insertInto('sites')
          .values({ id, ...data, created_at: ctx.now, updated_at: ctx.now })
          .execute();
        await audit(trx, actor, {
          action: 'site.create',
          entity_type: 'site',
          entity_id: id,
          site_id: id,
          details: { ...data, via: 'import' },
        });
      } else {
        const changes = changedFields(extra, { name: data.name, time_zone: data.time_zone });
        await trx
          .updateTable('sites')
          .set({
            name: data.name,
            time_zone: data.time_zone,
            version: extra.version + 1,
            updated_at: ctx.now,
          })
          .where('id', '=', extra.id)
          .execute();
        await audit(trx, actor, {
          action: 'site.update',
          entity_type: 'site',
          entity_id: extra.id,
          site_id: extra.id,
          details: { changes, via: 'import' },
        });
      }
    }
    return null;
  },
};
