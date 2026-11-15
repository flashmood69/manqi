import { describe, expect, test } from 'vitest';
import type { AssetKind } from '../schemas/assets.ts';
import { canBeChildOf, checkPlacement, type PlacementParent, searchText } from './assets.ts';

const SITE = 'site-1';
const OTHER_SITE = 'site-2';

function parent(kind: AssetKind, overrides: Partial<NonNullable<PlacementParent>> = {}) {
  return { id: 'parent', site_id: SITE, kind, archived: false, ...overrides };
}

describe('canBeChildOf (DECISIONS B-33)', () => {
  test('locations: at the top or under a location', () => {
    expect(canBeChildOf('location', null)).toBe(true);
    expect(canBeChildOf('location', 'location')).toBe(true);
    expect(canBeChildOf('location', 'equipment')).toBe(false);
    expect(canBeChildOf('location', 'component')).toBe(false);
  });

  test('equipment: at the top, under a location or under equipment', () => {
    expect(canBeChildOf('equipment', null)).toBe(true);
    expect(canBeChildOf('equipment', 'location')).toBe(true);
    expect(canBeChildOf('equipment', 'equipment')).toBe(true);
    expect(canBeChildOf('equipment', 'component')).toBe(false);
  });

  test('components: under equipment or a component only', () => {
    expect(canBeChildOf('component', null)).toBe(false);
    expect(canBeChildOf('component', 'location')).toBe(false);
    expect(canBeChildOf('component', 'equipment')).toBe(true);
    expect(canBeChildOf('component', 'component')).toBe(true);
  });
});

describe('checkPlacement', () => {
  const asset = { id: 'me', site_id: SITE, kind: 'equipment' as const };

  test('allowed placements', () => {
    expect(
      checkPlacement({ asset, parent: null, parentAncestorIds: [], childKinds: [] }),
    ).toBeNull();
    expect(
      checkPlacement({
        asset,
        parent: parent('location'),
        parentAncestorIds: ['building'],
        childKinds: ['component', 'equipment'],
      }),
    ).toBeNull();
  });

  test('the parent must be in the same site', () => {
    expect(
      checkPlacement({
        asset,
        parent: parent('location', { site_id: OTHER_SITE }),
        parentAncestorIds: [],
        childKinds: [],
      }),
    ).toBe('PARENT_OTHER_SITE');
  });

  test('the parent must not be archived', () => {
    expect(
      checkPlacement({
        asset,
        parent: parent('location', { archived: true }),
        parentAncestorIds: [],
        childKinds: [],
      }),
    ).toBe('PARENT_ARCHIVED');
  });

  test('no cycles: not under itself or one of its descendants', () => {
    expect(
      checkPlacement({
        asset,
        parent: parent('equipment', { id: 'me' }),
        parentAncestorIds: [],
        childKinds: [],
      }),
    ).toBe('CYCLE');
    expect(
      checkPlacement({
        asset,
        parent: parent('equipment', { id: 'grandchild' }),
        parentAncestorIds: ['child', 'me', 'hall'],
        childKinds: [],
      }),
    ).toBe('CYCLE');
  });

  test('kind ordering of the asset itself', () => {
    expect(
      checkPlacement({
        asset: { ...asset, kind: 'component' },
        parent: null,
        parentAncestorIds: [],
        childKinds: [],
      }),
    ).toBe('KIND_ORDER');
    expect(
      checkPlacement({
        asset: { ...asset, kind: 'location' },
        parent: parent('equipment'),
        parentAncestorIds: [],
        childKinds: [],
      }),
    ).toBe('KIND_ORDER');
  });

  test('kind ordering of its existing children when its kind changes', () => {
    // Equipment with a sub-equipment child cannot become a component.
    expect(
      checkPlacement({
        asset: { ...asset, kind: 'component' },
        parent: parent('equipment'),
        parentAncestorIds: [],
        childKinds: ['component', 'equipment'],
      }),
    ).toBe('CHILD_KIND_ORDER');
    // A location with equipment below cannot become equipment if it holds a location.
    expect(
      checkPlacement({
        asset: { ...asset, kind: 'equipment' },
        parent: null,
        parentAncestorIds: [],
        childKinds: ['location'],
      }),
    ).toBe('CHILD_KIND_ORDER');
  });
});

describe('searchText', () => {
  test('code, name and custom field values, lower-case, one line', () => {
    expect(
      searchText('P-101', 'Feed Pump', { serial_no: 'SN-77A', power_kw: 7.5, maker: 'ACME' }),
    ).toBe('p-101 feed pump sn-77a 7.5 acme');
    expect(searchText('HALL', 'Main hall', {})).toBe('hall main hall');
  });
});
