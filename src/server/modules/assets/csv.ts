// Asset CSV export and import (PRD PLT-04, DECISIONS B-10, B-26, B-37). Both use the same
// columns, so an export can be edited and imported again:
//   site, code, name, kind, parent, type, criticality, status, cf.<key>…
// Codes stand for the site, the parent asset, the asset type and the criticality. The asset
// code is the natural key. A column left out of the file keeps the stored value; a present but
// empty cell clears it (parent: top level; type, criticality, cf.*: none; status: unchanged).

import { sql, type Transaction } from 'kysely';
import { z } from 'zod';
import { checkPlacement, searchText } from '../../../shared/domain/assets.ts';
import { customFieldsSchema, type FieldDef } from '../../../shared/domain/custom-fields.ts';
import { can } from '../../../shared/domain/permissions.ts';
import { newId } from '../../../shared/ids.ts';
import {
  ASSET_KINDS,
  ASSET_STATUSES,
  type AssetKind,
  type AssetListItem,
  type AssetStatus,
} from '../../../shared/schemas/assets.ts';
import { codeSchema, textSchema } from '../../../shared/schemas/common.ts';
import type { ImportRowError } from '../../../shared/schemas/import.ts';
import { audit, userActor } from '../../audit.ts';
import type { Db } from '../../db/connection.ts';
import type { Database } from '../../db/schema.ts';
import type { Importer } from '../../import/framework.ts';
import { placementIssue, sameJson } from './service.ts';

export const ASSET_COLUMNS = [
  'site',
  'code',
  'name',
  'kind',
  'parent',
  'type',
  'criticality',
  'status',
] as const;
const REQUIRED = ['site', 'code', 'name', 'kind'] as const;
const OPTIONAL = ['parent', 'type', 'criticality', 'status'] as const;
const CF = 'cf.';

/** Field definitions of every asset type (archived included), by type id. */
async function loadTypes(db: Db | Transaction<Database>) {
  const rows = await db
    .selectFrom('asset_types')
    .select(['id', 'code', 'field_defs', 'archived_at'])
    .orderBy('code')
    .execute();
  return rows.map((r) => ({ ...r, field_defs: r.field_defs as FieldDef[] }));
}

/** `cf.<key>` for every field of every asset type: the custom field columns an import knows. */
export async function customFieldColumns(db: Db): Promise<string[]> {
  const keys = new Set<string>();
  for (const type of await loadTypes(db)) for (const def of type.field_defs) keys.add(def.key);
  return [...keys].map((k) => `${CF}${k}`);
}

// ── Export ───────────────────────────────────────────────────────────────────

/**
 * The CSV header and a row function for `items`: the import columns, plus `cf.<key>` for the
 * fields of the types the items use (by type code, then each type's field order).
 */
export async function assetCsv(db: Db, items: AssetListItem[]) {
  const ids = (values: (string | null)[]) => [
    ...new Set(values.filter((v): v is string => v !== null)),
  ];
  const siteIds = ids(items.map((a) => a.site_id));
  const parentIds = ids(items.map((a) => a.parent_id));
  const sites =
    siteIds.length === 0
      ? []
      : await db.selectFrom('sites').select(['id', 'code']).where('id', 'in', siteIds).execute();
  const parents =
    parentIds.length === 0
      ? []
      : await db.selectFrom('assets').select(['id', 'code']).where('id', 'in', parentIds).execute();
  const criticalities = await db
    .selectFrom('lookups')
    .select(['id', 'code'])
    .where('category', '=', 'criticality')
    .execute();
  const types = await loadTypes(db);
  const used = new Set(items.map((a) => a.type_id));
  const keys: string[] = [];
  for (const type of types) {
    if (!used.has(type.id)) continue;
    for (const def of type.field_defs) if (!keys.includes(def.key)) keys.push(def.key);
  }

  const code = (rows: { id: string; code: string }[]) => new Map(rows.map((r) => [r.id, r.code]));
  const siteCode = code(sites);
  const parentCode = code(parents);
  const typeCode = code(types);
  const criticalityCode = code(criticalities);
  const of = (map: Map<string, string>, id: string | null) =>
    id === null ? '' : (map.get(id) ?? '');

  return {
    header: [...ASSET_COLUMNS, ...keys.map((k) => `${CF}${k}`)],
    row: (a: AssetListItem) => [
      of(siteCode, a.site_id),
      a.code,
      a.name,
      a.kind,
      of(parentCode, a.parent_id),
      of(typeCode, a.type_id),
      of(criticalityCode, a.criticality_id),
      a.status,
      ...keys.map((k) => {
        const v = a.custom_fields[k];
        return typeof v === 'number' || typeof v === 'string' ? v : '';
      }),
    ],
  };
}

// ── Import ───────────────────────────────────────────────────────────────────

type Row = {
  site: string;
  code: string;
  name: string;
  kind: AssetKind;
  parent: string;
  type: string;
  criticality: string;
  status: AssetStatus | '';
  /** Custom field cells by key (`cf.` removed). */
  cf: Record<string, string>;
};

const optionalCode = z.string().trim().toUpperCase();

const rowSchema = z
  .looseObject({
    site: codeSchema,
    code: codeSchema,
    name: textSchema(),
    kind: z
      .string()
      .trim()
      .toLowerCase()
      .refine((v) => (ASSET_KINDS as readonly string[]).includes(v), {
        message: `must be one of ${ASSET_KINDS.join(', ')}`,
      }),
    parent: optionalCode,
    type: optionalCode,
    criticality: optionalCode,
    status: z
      .string()
      .trim()
      .toLowerCase()
      .refine((v) => v === '' || (ASSET_STATUSES as readonly string[]).includes(v), {
        message: `must be empty or one of ${ASSET_STATUSES.join(', ')}`,
      }),
  })
  // The cf.<key> columns: their names depend on the asset types (checked by the importer).
  .catchall(z.string())
  .transform(
    (v): Row => ({
      site: v.site,
      code: v.code,
      name: v.name,
      kind: v.kind as AssetKind,
      parent: v.parent,
      type: v.type,
      criticality: v.criticality,
      status: v.status as AssetStatus | '',
      cf: Object.fromEntries(
        Object.entries(v)
          .filter(([k]) => k.startsWith(CF))
          .map(([k, value]) => [k.slice(CF.length), String(value)]),
      ),
    }),
  );

type Values = {
  site_id: string;
  name: string;
  kind: AssetKind;
  parent_id: string | null;
  type_id: string | null;
  criticality_id: string | null;
  status: AssetStatus;
  custom_fields: Record<string, unknown>;
};

type ExistingAsset = {
  id: string;
  site_id: string;
  code: string;
  name: string;
  kind: AssetKind;
  parent_id: string | null;
  type_id: string | null;
  criticality_id: string | null;
  status: AssetStatus;
  custom_fields: Record<string, unknown>;
  version: number;
  archived_at: Date | null;
};

type Planned = { id: string; existing: ExistingAsset | null; values: Values };

/** A cell as the custom field's value: numbers parsed, empty cells `null` (no value). */
function cellValue(def: FieldDef, text: string): unknown {
  const v = text.trim();
  if (v === '') return null;
  if (def.type === 'number') {
    const n = Number(v);
    return Number.isFinite(n) ? n : v;
  }
  return v;
}

/**
 * The importer for one file. `present` holds the file's (lower-case) column names, because a
 * left-out column keeps the stored value while an empty cell clears it; `cfColumns` are the
 * `cf.<key>` columns of all asset types.
 */
export function assetsImporter(options: {
  cfColumns: string[];
  present: ReadonlySet<string>;
}): Importer<Row, Planned, null> {
  const { present } = options;
  return {
    required: REQUIRED,
    optional: [...OPTIONAL, ...options.cfColumns],
    rowSchema,
    key: (row) => row.code,
    keyColumn: 'code',
    lock: async (trx) => {
      await sql`lock table assets in share row exclusive mode`.execute(trx);
    },
    plan: async (trx, ctx, rows) => {
      const sites = await trx.selectFrom('sites').select(['id', 'code', 'archived_at']).execute();
      const siteByCode = new Map(sites.map((s) => [s.code, s]));
      const types = await loadTypes(trx);
      const typeByCode = new Map(types.map((ty) => [ty.code, ty]));
      const typeById = new Map(types.map((ty) => [ty.id, ty]));
      const criticalities = await trx
        .selectFrom('lookups')
        .select(['id', 'code', 'archived_at'])
        .where('category', '=', 'criticality')
        .execute();
      const criticalityByCode = new Map(criticalities.map((c) => [c.code, c]));

      // Every asset of the sites in the file, plus any asset a row names by code: enough to
      // judge each row as if the whole file were applied.
      const siteIds = [
        ...new Set(
          rows.map((r) => siteByCode.get(r.data.site)?.id).filter((id) => id !== undefined),
        ),
      ];
      const codes = [...new Set(rows.flatMap((r) => [r.data.code, r.data.parent]).filter(Boolean))];
      const existing: ExistingAsset[] = await trx
        .selectFrom('assets')
        .select([
          'id',
          'site_id',
          'code',
          'name',
          'kind',
          'parent_id',
          'type_id',
          'criticality_id',
          'status',
          'custom_fields',
          'version',
          'archived_at',
        ])
        .where((eb) =>
          eb.or([
            ...(siteIds.length > 0 ? [eb('site_id', 'in', siteIds)] : []),
            ...(codes.length > 0 ? [eb('code', 'in', codes)] : []),
          ]),
        )
        .execute();
      const existingByCode = new Map(existing.map((a) => [a.code, a]));

      // Pass 1: each row's own values.
      type Draft = { row: number; data: Row; errors: ImportRowError[]; planned?: Planned };
      const drafts: Draft[] = rows.map(({ row, data }) => {
        const errors: ImportRowError[] = [];
        const fail = (column: string, message: string): Draft => {
          errors.push({ row, column, message });
          return { row, data, errors };
        };
        const site = siteByCode.get(data.site);
        if (!site) return fail('site', 'unknown site code');
        if (!can(ctx.user, 'assets.manage', { site_id: site.id })) {
          return fail('site', 'you do not manage assets of this site');
        }
        const before = existingByCode.get(data.code) ?? null;
        if (before && before.site_id !== site.id) {
          return fail('site', 'the site of an existing asset cannot change');
        }
        if (!before && site.archived_at !== null) return fail('site', 'the site is archived');

        let typeId = before?.type_id ?? null;
        if (present.has('type')) {
          const type = data.type === '' ? null : typeByCode.get(data.type);
          if (type === undefined)
            errors.push({ row, column: 'type', message: 'unknown asset type code' });
          else if (type && type.archived_at !== null && type.id !== before?.type_id) {
            errors.push({ row, column: 'type', message: 'the asset type is archived' });
          } else typeId = type?.id ?? null;
        }
        let criticalityId = before?.criticality_id ?? null;
        if (present.has('criticality')) {
          const c = data.criticality === '' ? null : criticalityByCode.get(data.criticality);
          if (c === undefined) {
            errors.push({ row, column: 'criticality', message: 'unknown criticality code' });
          } else if (c && c.archived_at !== null && c.id !== before?.criticality_id) {
            errors.push({ row, column: 'criticality', message: 'the criticality is archived' });
          } else criticalityId = c?.id ?? null;
        }

        // Custom fields against the row's type (B-32); errors point at the cf.<key> column.
        let customFields: Record<string, unknown> = before?.custom_fields ?? {};
        if (!errors.some((e) => e.column === 'type')) {
          const type = typeId === null ? null : (typeById.get(typeId) ?? null);
          const defs = type?.field_defs ?? [];
          const values: Record<string, unknown> = { ...customFields };
          for (const [key, text] of Object.entries(data.cf)) {
            if (!present.has(`${CF}${key}`)) continue;
            const def = defs.find((d) => d.key === key);
            if (def) values[key] = cellValue(def, text);
            else if (text.trim() !== '') {
              errors.push({
                row,
                column: `${CF}${key}`,
                message: `not a field of ${type ? `asset type ${type.code}` : 'an asset without type'}`,
              });
            } else delete values[key];
          }
          const checked = customFieldsSchema(defs).safeParse(values);
          if (checked.success) customFields = checked.data;
          else {
            for (const issue of checked.error.issues) {
              const [key] = issue.path;
              errors.push(
                key === undefined
                  ? {
                      row,
                      column: 'type',
                      message:
                        'stored field values do not fit this asset type; clear them with their cf.* columns',
                    }
                  : { row, column: `${CF}${String(key)}`, message: issue.message },
              );
            }
          }
        }
        if (errors.length > 0) return { row, data, errors };

        const status: AssetStatus = data.status || before?.status || 'operational';
        return {
          row,
          data,
          errors,
          planned: {
            id: before?.id ?? newId(),
            existing: before,
            values: {
              site_id: site.id,
              name: data.name,
              kind: data.kind,
              // Resolved in pass 2.
              parent_id: before?.parent_id ?? null,
              type_id: typeId,
              criticality_id: criticalityId,
              status,
              custom_fields: customFields,
            },
          },
        };
      });

      // Pass 2: parents, by code from the file or the database; then the hierarchy rules on
      // the tree as it will be once the whole file is applied (B-33).
      const idByCode = new Map(existing.map((a) => [a.code, a.id]));
      for (const d of drafts) if (d.planned) idByCode.set(d.data.code, d.planned.id);
      for (const d of drafts) {
        if (!d.planned || !present.has('parent')) continue;
        if (d.data.parent === '') d.planned.values.parent_id = null;
        else {
          const parentId = idByCode.get(d.data.parent);
          if (parentId === undefined) {
            d.errors.push({ row: d.row, column: 'parent', message: 'unknown asset code' });
          } else d.planned.values.parent_id = parentId;
        }
      }
      type Node = {
        id: string;
        site_id: string;
        kind: AssetKind;
        parent_id: string | null;
        archived: boolean;
      };
      const tree = new Map<string, Node>();
      for (const a of existing) {
        tree.set(a.id, {
          id: a.id,
          site_id: a.site_id,
          kind: a.kind,
          parent_id: a.parent_id,
          archived: a.archived_at !== null,
        });
      }
      for (const d of drafts) {
        if (!d.planned || d.errors.length > 0) continue;
        const { id, existing: before, values } = d.planned;
        tree.set(id, {
          id,
          site_id: values.site_id,
          kind: values.kind,
          parent_id: values.parent_id,
          archived: before?.archived_at != null,
        });
      }
      const ancestorsOf = (id: string | null): string[] => {
        const seen: string[] = [];
        let current = id === null ? undefined : tree.get(id);
        while (current?.parent_id && !seen.includes(current.parent_id)) {
          seen.push(current.parent_id);
          current = tree.get(current.parent_id);
        }
        return seen;
      };
      for (const d of drafts) {
        if (!d.planned || d.errors.length > 0) continue;
        const { id, existing: before, values } = d.planned;
        const moved =
          !before || before.parent_id !== values.parent_id || before.kind !== values.kind;
        if (!moved) continue;
        const parentNode = values.parent_id === null ? null : (tree.get(values.parent_id) ?? null);
        const problem = checkPlacement({
          asset: { id, site_id: values.site_id, kind: values.kind },
          parent: parentNode && {
            id: parentNode.id,
            site_id: parentNode.site_id,
            kind: parentNode.kind,
            archived: parentNode.archived,
          },
          parentAncestorIds: ancestorsOf(values.parent_id),
          childKinds: [...tree.values()]
            .filter((n) => n.parent_id === id && !n.archived)
            .map((n) => n.kind),
        });
        if (problem !== null) {
          const issue = placementIssue(problem, values.kind);
          d.errors.push({
            row: d.row,
            column: issue.field === 'parent_id' ? 'parent' : 'kind',
            message: issue.message,
          });
        }
      }

      return drafts.map((d) => {
        if (!d.planned || d.errors.length > 0) return { row: d.row, errors: d.errors };
        const { existing: before, values } = d.planned;
        if (!before)
          return { row: d.row, data: d.data, action: 'create' as const, extra: d.planned };
        const same =
          before.name === values.name &&
          before.kind === values.kind &&
          before.parent_id === values.parent_id &&
          before.type_id === values.type_id &&
          before.criticality_id === values.criticality_id &&
          before.status === values.status &&
          sameJson(before.custom_fields, values.custom_fields);
        return {
          row: d.row,
          data: d.data,
          action: same ? ('unchanged' as const) : ('update' as const),
          extra: d.planned,
        };
      });
    },
    apply: async (trx, ctx, rows) => {
      const actor = { now: ctx.now, actor: userActor(ctx.user) };
      // New assets parents first, so every parent exists when its child is inserted.
      const created = new Map(
        rows.filter((r) => r.extra.existing === null).map((r) => [r.extra.id, r]),
      );
      const depth = (id: string): number => {
        const parent = created.get(id)?.extra.values.parent_id;
        return parent && created.has(parent) ? 1 + depth(parent) : 0;
      };
      const creates = [...created.values()].sort((a, b) => depth(a.extra.id) - depth(b.extra.id));
      for (const { data, extra } of creates) {
        const v = extra.values;
        await trx
          .insertInto('assets')
          .values({
            id: extra.id,
            site_id: v.site_id,
            parent_id: v.parent_id,
            kind: v.kind,
            type_id: v.type_id,
            code: data.code,
            name: v.name,
            status: v.status,
            criticality_id: v.criticality_id,
            custom_fields: JSON.stringify(v.custom_fields),
            search_text: searchText(data.code, v.name, v.custom_fields),
            created_at: ctx.now,
            updated_at: ctx.now,
          })
          .execute();
        await audit(trx, actor, {
          action: 'asset.create',
          entity_type: 'asset',
          entity_id: extra.id,
          site_id: v.site_id,
          details: {
            code: data.code,
            name: v.name,
            kind: v.kind,
            parent_id: v.parent_id,
            type_id: v.type_id,
            criticality_id: v.criticality_id,
            status: v.status,
            custom_fields: v.custom_fields,
            via: 'import',
          },
        });
      }

      for (const { data, extra } of rows) {
        const before = extra.existing;
        if (!before) continue;
        const v = extra.values;
        const changes: Record<string, { from: unknown; to: unknown }> = {};
        for (const key of ['name', 'kind', 'parent_id', 'type_id', 'criticality_id'] as const) {
          if (before[key] !== v[key]) changes[key] = { from: before[key], to: v[key] };
        }
        if (!sameJson(before.custom_fields, v.custom_fields)) {
          changes.custom_fields = { from: before.custom_fields, to: v.custom_fields };
        }
        await trx
          .updateTable('assets')
          .set({
            name: v.name,
            kind: v.kind,
            parent_id: v.parent_id,
            type_id: v.type_id,
            criticality_id: v.criticality_id,
            status: v.status,
            custom_fields: JSON.stringify(v.custom_fields),
            search_text: searchText(data.code, v.name, v.custom_fields),
            version: before.version + 1,
            updated_at: ctx.now,
          })
          .where('id', '=', before.id)
          .execute();
        if (Object.keys(changes).length > 0) {
          await audit(trx, actor, {
            action: 'asset.update',
            entity_type: 'asset',
            entity_id: before.id,
            site_id: before.site_id,
            details: { changes, via: 'import' },
          });
        }
        // Status changes keep their own event, so the status history stays complete (B-34).
        if (before.status !== v.status) {
          await audit(trx, actor, {
            action: 'asset.status',
            entity_type: 'asset',
            entity_id: before.id,
            site_id: before.site_id,
            details: { code: data.code, from: before.status, to: v.status, note: 'CSV import' },
          });
        }
      }
      return null;
    },
  };
}
