// Asset hierarchy rules (PRD AST-01, DECISIONS B-33). Pure: the caller loads the parent, the
// parent's ancestors and the asset's children inside its transaction and passes them in.
// Shared by the server and the asset forms.

import type { AssetKind } from '../schemas/assets.ts';

/**
 * Where each kind may sit: locations at the top or under a location; equipment at the top,
 * under a location or under equipment (skids, package units); components under equipment or
 * another component. `null` is the top of the site.
 */
const ALLOWED_PARENTS: Record<AssetKind, readonly (AssetKind | null)[]> = {
  location: [null, 'location'],
  equipment: [null, 'location', 'equipment'],
  component: ['equipment', 'component'],
};

/** Whether an asset of `kind` may sit under a parent of `parentKind` (`null`: no parent). */
export function canBeChildOf(kind: AssetKind, parentKind: AssetKind | null): boolean {
  return ALLOWED_PARENTS[kind].includes(parentKind);
}

export type PlacementParent = {
  id: string;
  site_id: string;
  kind: AssetKind;
  archived: boolean;
} | null;

export type PlacementProblem =
  | 'PARENT_OTHER_SITE'
  | 'PARENT_ARCHIVED'
  | 'CYCLE'
  | 'KIND_ORDER'
  | 'CHILD_KIND_ORDER';

/**
 * Why `asset` cannot sit under `parent`, or null when it can.
 * - `parentAncestorIds`: ids of the parent's ancestors (the parent itself excluded);
 * - `childKinds`: kinds of the asset's current children (none for a new asset).
 */
export function checkPlacement(input: {
  asset: { id: string; site_id: string; kind: AssetKind };
  parent: PlacementParent;
  parentAncestorIds: readonly string[];
  childKinds: readonly AssetKind[];
}): PlacementProblem | null {
  const { asset, parent } = input;
  if (parent !== null) {
    if (parent.site_id !== asset.site_id) return 'PARENT_OTHER_SITE';
    if (parent.archived) return 'PARENT_ARCHIVED';
    if (parent.id === asset.id || input.parentAncestorIds.includes(asset.id)) return 'CYCLE';
  }
  if (!canBeChildOf(asset.kind, parent?.kind ?? null)) return 'KIND_ORDER';
  if (input.childKinds.some((kind) => !canBeChildOf(kind, asset.kind))) return 'CHILD_KIND_ORDER';
  return null;
}

/** The lower-case text the asset search matches: code, name and custom field values. */
export function searchText(
  code: string,
  name: string,
  customFields: Record<string, unknown>,
): string {
  return [code, name, ...Object.values(customFields).map(String)].join(' ').toLowerCase();
}
