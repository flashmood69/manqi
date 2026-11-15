import { describe, expect, test } from 'vitest';
import { ASSET_KINDS, ASSET_STATUSES } from './assets.ts';

describe('asset enumerations', () => {
  // Must match assets_kind_check and assets_status_check in 0005_assets.
  test('kinds, from container to part', () => {
    expect(ASSET_KINDS).toEqual(['location', 'equipment', 'component']);
  });

  test('statuses of PRD AST-03', () => {
    expect(ASSET_STATUSES).toEqual(['operational', 'degraded', 'down', 'decommissioned']);
  });
});
