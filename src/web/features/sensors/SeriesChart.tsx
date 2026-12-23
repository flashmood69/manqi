// A sensor history chart (DECISIONS B-93): the average as a line and the min–max range as a
// band, times in the site's time zone. Loaded lazily by the Sensors panel, so recharts is only
// downloaded when a chart is shown. The text summary next to it carries the same information.

import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { SeriesRange } from '../../../shared/domain/telemetry.ts';
import { currentLocale } from '../../../shared/i18n/index.ts';
import type { SeriesPoint } from '../../../shared/schemas/telemetry.ts';
import { formatNumber } from '../../lib/format.ts';

const TICK_FORMAT: Record<SeriesRange, Intl.DateTimeFormatOptions> = {
  '24h': { hour: '2-digit', minute: '2-digit' },
  '7d': { weekday: 'short', day: 'numeric' },
  '90d': { month: 'short', day: 'numeric' },
};

/** Evenly spaced ticks across the whole period, so labels never repeat. */
const TICKS = 7;

export default function SeriesChart({
  points,
  range,
  from,
  to,
  unit,
  timeZone,
}: {
  points: SeriesPoint[];
  range: SeriesRange;
  /** The period shown: the whole range, also where there is no data. */
  from: string;
  to: string;
  unit: string;
  timeZone: string;
}) {
  const start = new Date(from).getTime();
  const end = new Date(to).getTime();
  const ticks = Array.from(
    { length: TICKS },
    (_, i) => start + Math.round(((end - start) * i) / (TICKS - 1)),
  );
  const tick = new Intl.DateTimeFormat(currentLocale(), { ...TICK_FORMAT[range], timeZone });
  const full = new Intl.DateTimeFormat(currentLocale(), {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone,
  });
  const data = points.map((p) => ({
    t: new Date(p.at).getTime(),
    avg: p.avg,
    band: [p.min, p.max] as [number, number],
  }));
  return (
    <div className="h-40 w-full" aria-hidden="true">
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={data} margin={{ top: 4, right: 8, bottom: 0, left: 0 }}>
          <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" />
          <XAxis
            dataKey="t"
            type="number"
            scale="time"
            domain={[start, end]}
            ticks={ticks}
            tickFormatter={(v: number) => tick.format(new Date(v))}
            stroke="var(--muted-foreground)"
            fontSize={12}
          />
          <YAxis
            width={48}
            tickFormatter={(v: number) => formatNumber(v)}
            stroke="var(--muted-foreground)"
            fontSize={12}
            domain={['auto', 'auto']}
          />
          <Tooltip
            labelFormatter={(v) => full.format(new Date(Number(v)))}
            formatter={(value) =>
              Array.isArray(value)
                ? `${formatNumber(Number(value[0]))} – ${formatNumber(Number(value[1]))} ${unit}`
                : `${formatNumber(Number(value))} ${unit}`
            }
          />
          <Area
            dataKey="band"
            name="min–max"
            stroke="none"
            fill="var(--muted-foreground)"
            fillOpacity={0.2}
            isAnimationActive={false}
          />
          <Line
            dataKey="avg"
            name="avg"
            stroke="var(--primary)"
            dot={points.length < 3}
            strokeWidth={2}
            isAnimationActive={false}
          />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}
