// The demo plant (`npm run seed`, DECISIONS B-37).

import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { loadDemoPlant } from '../../src/server/seed/demo-plant.ts';
import { checkPlacement } from '../../src/shared/domain/assets.ts';
import { customFieldsSchema, type FieldDef } from '../../src/shared/domain/custom-fields.ts';
import { insertAsset, insertLookup, insertSite } from '../factories.ts';
import { createMigratedDatabase, type FreshDatabase } from '../helpers/testDatabase.ts';

const NOW = new Date('2026-11-15T09:00:00.000Z');

let fresh: FreshDatabase;
beforeEach(async () => {
  fresh = await createMigratedDatabase();
});
afterEach(() => fresh.drop());

describe('loadDemoPlant', () => {
  test('loads two sites, the demo vocabulary, asset types and a valid asset tree', async () => {
    const result = await loadDemoPlant(fresh.db, NOW);
    expect(result).toMatchObject({ loaded: true, sites: 2, asset_types: 8 });
    if (!result.loaded) return;
    expect(result.assets).toBeGreaterThan(60);

    const sites = await fresh.db
      .selectFrom('sites')
      .select(['id', 'code'])
      .orderBy('code')
      .execute();
    expect(sites.map((s) => s.code)).toEqual(['HILLSIDE', 'RIVERSIDE']);
    // B-30: a catch-all work category, and every type preselects a category.
    const other = await fresh.db
      .selectFrom('lookups')
      .select('id')
      .where('category', '=', 'work_category')
      .where('code', '=', 'OTHER')
      .executeTakeFirst();
    expect(other).toBeDefined();
    const types = await fresh.db.selectFrom('asset_types').selectAll().execute();
    expect(types.every((ty) => ty.default_work_category_id !== null)).toBe(true);

    // Every asset satisfies the same rules as the API (B-32, B-33).
    const assets = await fresh.db.selectFrom('assets').selectAll().execute();
    expect(assets).toHaveLength(result.assets);
    const byId = new Map(assets.map((a) => [a.id, a]));
    for (const a of assets) {
      const parent = a.parent_id ? byId.get(a.parent_id) : undefined;
      expect(
        checkPlacement({
          asset: { id: a.id, site_id: a.site_id, kind: a.kind },
          parent: parent
            ? { id: parent.id, site_id: parent.site_id, kind: parent.kind, archived: false }
            : null,
          parentAncestorIds: [],
          childKinds: assets.filter((c) => c.parent_id === a.id).map((c) => c.kind),
        }),
        a.code,
      ).toBeNull();
      const type = types.find((ty) => ty.id === a.type_id);
      expect(
        customFieldsSchema((type?.field_defs ?? []) as FieldDef[]).safeParse(a.custom_fields)
          .success,
        a.code,
      ).toBe(true);
      expect(a.search_text).toContain(a.code.toLowerCase());
    }
    // Some assets show the other statuses.
    expect(new Set(assets.map((a) => a.status))).toEqual(
      new Set(['operational', 'degraded', 'down']),
    );

    // Everything is audited as a system action.
    const events = await fresh.db
      .selectFrom('audit_events')
      .select(['action', 'actor_type'])
      .execute();
    expect(events.every((e) => e.actor_type === 'system')).toBe(true);
    expect(events.filter((e) => e.action === 'asset.create')).toHaveLength(result.assets);
  });

  test('keeps existing lookups with the same code', async () => {
    const mine = await insertLookup(fresh.db, {
      category: 'criticality',
      code: 'A',
      label: 'Mine',
    });
    const result = await loadDemoPlant(fresh.db, NOW);
    expect(result.loaded).toBe(true);
    const a = await fresh.db
      .selectFrom('lookups')
      .selectAll()
      .where('category', '=', 'criticality')
      .where('code', '=', 'A')
      .execute();
    expect(a).toEqual([expect.objectContaining({ id: mine.id, label: 'Mine' })]);
  });

  test('loads nothing a second time, nor into an installation with assets or demo codes', async () => {
    expect((await loadDemoPlant(fresh.db, NOW)).loaded).toBe(true);
    const count = async () => (await fresh.db.selectFrom('assets').select('id').execute()).length;
    const before = await count();
    expect(await loadDemoPlant(fresh.db, NOW)).toEqual({
      loaded: false,
      reason: 'the installation already has assets',
    });
    expect(await count()).toBe(before);
  });

  test('refuses when a demo site code is taken; nothing is written', async () => {
    await insertSite(fresh.db, { code: 'HILLSIDE' });
    expect(await loadDemoPlant(fresh.db, NOW)).toEqual({
      loaded: false,
      reason: 'a site with code HILLSIDE exists',
    });
    expect(await fresh.db.selectFrom('lookups').select('id').execute()).toEqual([]);
  });

  test('refuses when assets exist', async () => {
    const site = await insertSite(fresh.db);
    await insertAsset(fresh.db, { site_id: site.id });
    expect((await loadDemoPlant(fresh.db, NOW)).loaded).toBe(false);
  });
});
