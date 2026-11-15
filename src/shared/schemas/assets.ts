// Assets and asset types (ARCHITECTURE §7, PRD AST-01–06). Request/response schemas are
// added with the asset type and asset CRUD tasks of M3.

/** Locations (building, floor, area) hold equipment; equipment holds components. */
export const ASSET_KINDS = ['location', 'equipment', 'component'] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];

/** PRD AST-03. */
export const ASSET_STATUSES = ['operational', 'degraded', 'down', 'decommissioned'] as const;
export type AssetStatus = (typeof ASSET_STATUSES)[number];
