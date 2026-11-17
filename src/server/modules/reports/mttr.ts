// MTTR by asset or location (PRD RPT-02, DECISIONS B-18, B-71, B-73): corrective work orders
// whose latest completion falls in the period (site days of their site), each with its repair
// time from the timeline (`repairTime()`), summarized per group (`mttrSummary()`).

import {
  inPeriod,
  type MttrEvent,
  mttrSummary,
  repairTime,
  sitePeriod,
} from '../../../shared/domain/kpi.ts';
import type { AssetKind } from '../../../shared/schemas/assets.ts';
import type { MttrQuery, MttrReport, MttrRow } from '../../../shared/schemas/reports.ts';
import { type ReportsContext, reportSites, roughBounds } from './common.ts';

type AssetNode = {
  id: string;
  parent_id: string | null;
  kind: AssetKind;
  code: string;
  name: string;
  site_code: string;
};

/** The nearest location at or above the asset (B-73); null when there is none. */
export function nearestLocation(
  assetId: string,
  assets: ReadonlyMap<string, AssetNode>,
): AssetNode | null {
  const seen = new Set<string>();
  let node = assets.get(assetId);
  while (node && !seen.has(node.id)) {
    if (node.kind === 'location') return node;
    seen.add(node.id);
    node = node.parent_id === null ? undefined : assets.get(node.parent_id);
  }
  return null;
}

export async function getMttr(ctx: ReportsContext, query: MttrQuery): Promise<MttrReport> {
  const empty = { from: query.from, to: query.to, group: query.group, rows: [] };
  const sites = reportSites(ctx.user, query.site_id);
  if (sites !== null && sites.length === 0) return { ...empty, totals: mttrSummary([]) };
  const { lo, hi } = roughBounds(query.from, query.to);

  let events = ctx.db
    .selectFrom('wo_events as e')
    .innerJoin('work_orders as w', 'w.id', 'e.wo_id')
    .innerJoin('sites as s', 's.id', 'w.site_id')
    .select(['e.wo_id', 'e.to_status', 'e.occurred_at', 'w.asset_id', 's.time_zone'])
    .where('e.event_type', '=', 'status_change')
    .where('w.kind', '=', 'corrective')
    .where('w.status', 'in', ['completed', 'verified'])
    .where('w.id', 'in', (eb) =>
      eb
        .selectFrom('wo_events as c')
        .select('c.wo_id')
        .where('c.event_type', '=', 'status_change')
        .where('c.to_status', '=', 'completed')
        .where('c.occurred_at', '>=', lo)
        .where('c.occurred_at', '<', hi),
    );
  if (sites !== null) events = events.where('w.site_id', 'in', sites);
  const rows = await events.execute();

  const byWo = new Map<string, { asset_id: string | null; zone: string; events: MttrEvent[] }>();
  for (const row of rows) {
    const wo = byWo.get(row.wo_id) ?? { asset_id: row.asset_id, zone: row.time_zone, events: [] };
    wo.events.push({
      to_status: row.to_status as MttrEvent['to_status'],
      occurred_at: row.occurred_at.toISOString(),
    });
    byWo.set(row.wo_id, wo);
  }

  let assetQuery = ctx.db
    .selectFrom('assets as a')
    .innerJoin('sites as s', 's.id', 'a.site_id')
    .select(['a.id', 'a.parent_id', 'a.kind', 'a.code', 'a.name', 's.code as site_code']);
  if (sites !== null) assetQuery = assetQuery.where('a.site_id', 'in', sites);
  const assets = new Map((await assetQuery.execute()).map((a) => [a.id, a]));

  const groups = new Map<string, { node: AssetNode | null; minutes: number[] }>();
  const all: number[] = [];
  for (const wo of byWo.values()) {
    const time = repairTime(wo.events);
    if (time === null || !inPeriod(time.completed_at, sitePeriod(query.from, query.to, wo.zone))) {
      continue;
    }
    let node: AssetNode | null = null;
    if (wo.asset_id !== null) {
      node =
        query.group === 'asset'
          ? (assets.get(wo.asset_id) ?? null)
          : nearestLocation(wo.asset_id, assets);
    }
    const key = node?.id ?? '';
    const group = groups.get(key) ?? { node, minutes: [] };
    group.minutes.push(time.minutes);
    groups.set(key, group);
    all.push(time.minutes);
  }

  const result: MttrRow[] = [...groups.values()]
    .map(({ node, minutes }) => ({
      asset_id: node?.id ?? null,
      asset_code: node?.code ?? null,
      asset_name: node?.name ?? null,
      asset_kind: node?.kind ?? null,
      site_code: node?.site_code ?? null,
      ...mttrSummary(minutes),
    }))
    .sort(
      (a, b) =>
        b.count - a.count ||
        (a.asset_code === null ? 1 : 0) - (b.asset_code === null ? 1 : 0) ||
        (a.asset_code ?? '').localeCompare(b.asset_code ?? ''),
    );
  return { ...empty, rows: result, totals: mttrSummary(all) };
}
