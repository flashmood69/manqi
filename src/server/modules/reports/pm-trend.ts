// PM compliance trend (PRD RPT-03, DECISIONS B-18, B-60, B-73): the M6 compliance populations
// per calendar month of `due_on`, so the totals match `/pm-compliance` for the same filters.

import { DEFAULT_PM_GRACE_DAYS, pmComplianceSummary } from '../../../shared/domain/kpi.ts';
import type { PmTrendQuery, PmTrendReport } from '../../../shared/schemas/reports.ts';
import { classified } from '../pm/compliance.ts';
import type { ReportsContext } from './common.ts';

/** `YYYY-MM` of every month from `from` to `to`, oldest first. */
export function monthsBetween(from: string, to: string): string[] {
  const months: string[] = [];
  let [y = 1970, m = 1] = from.split('-').map(Number);
  const last = to.slice(0, 7);
  for (;;) {
    const month = `${y}-${String(m).padStart(2, '0')}`;
    months.push(month);
    if (month >= last) return months;
    m += 1;
    if (m === 13) {
      m = 1;
      y += 1;
    }
  }
}

export async function getPmTrend(ctx: ReportsContext, query: PmTrendQuery): Promise<PmTrendReport> {
  const graceDays = DEFAULT_PM_GRACE_DAYS;
  const items = await classified(ctx, query, graceDays);
  return {
    from: query.from,
    to: query.to,
    grace_days: graceDays,
    months: monthsBetween(query.from, query.to).map((month) => ({
      month,
      ...pmComplianceSummary(
        items.filter((i) => i.due_on.startsWith(month)).map((i) => i.compliance),
      ),
    })),
    totals: pmComplianceSummary(items.map((i) => i.compliance)),
  };
}
