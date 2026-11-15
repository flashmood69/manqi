import { expect, test } from 'vitest';
import { auditQuerySchema } from './audit.ts';

test('defaults: JSON, 50 per page', () => {
  expect(auditQuerySchema.parse({})).toEqual({ format: 'json', limit: 50, offset: 0 });
});

test('filters are validated', () => {
  const ok = auditQuerySchema.parse({
    entity_type: 'site',
    entity_id: 'backup.keep',
    actor_id: '019a8c7e-0000-7000-8000-0000000000e1',
    action: 'site.update',
    from: '2026-11-01T00:00:00+01:00',
    to: '2026-11-02T00:00:00Z',
    format: 'csv',
  });
  expect(ok).toMatchObject({ action: 'site.update', format: 'csv' });
  for (const bad of [
    { action: 'Site.Update' },
    { entity_type: 'site; drop' },
    { actor_id: 'nope' },
    { from: '2026-11-01' },
    { from: '2026-11-02T00:00:00Z', to: '2026-11-01T00:00:00Z' },
    { from: '2026-11-02T00:00:00Z', to: '2026-11-02T00:00:00Z' },
    { limit: '0' },
    { format: 'xlsx' },
  ]) {
    expect(auditQuerySchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  }
});
