// The asset page's Sensors panel (PRD IOT-01, IOT-02, IOT-06; DECISIONS B-88, B-89): the
// sensors configured on the asset with their latest reading and a chart of the last 24 hours,
// 7 days or 90 days (B-93), refreshed every minute. Admins and Managers of the site add
// sensors, change unit and kind while a sensor has no readings, and archive or restore. Each
// sensor shows its rules (SensorRules.tsx, B-97).

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, lazy, Suspense, useState } from 'react';
import { can } from '../../../shared/domain/permissions.ts';
import {
  SERIES_RANGES,
  type SeriesRange,
  summarizeSeries,
} from '../../../shared/domain/telemetry.ts';
import { t } from '../../../shared/i18n/index.ts';
import { newId } from '../../../shared/ids.ts';
import type { ListResponse } from '../../../shared/schemas/common.ts';
import type { Rule } from '../../../shared/schemas/rules.ts';
import {
  SENSOR_KINDS,
  type Sensor,
  type SensorKind,
  type SensorSeries,
} from '../../../shared/schemas/telemetry.ts';
import { saveErrorMessage } from '../../admin/errors.ts';
import { Button } from '../../components/ui/button.tsx';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '../../components/ui/dialog.tsx';
import { Input, Label } from '../../components/ui/input.tsx';
import { ApiError, api } from '../../lib/api.ts';
import { formatInstant, formatNumber } from '../../lib/format.ts';
import { useSession } from '../../session.tsx';
import { SELECT_CLASS } from '../assets/common.tsx';
import { MeterReadingDialog } from './MeterReadingDialog.tsx';
import { RULES_KEY, SensorRules } from './SensorRules.tsx';

/** Every sensor query starts with this key; live `sensor.changed` events invalidate it. */
export const SENSORS_KEY = ['sensors'] as const;

type PanelAsset = { id: string; site_id: string; code: string; archived: boolean };

/** Latest values and charts refresh this often while the page is open (B-93). */
const REFRESH_MS = 60_000;

// recharts is downloaded only when a chart is shown (B-93: keeps the PWA's first load small).
const SeriesChart = lazy(() => import('./SeriesChart.tsx'));

const RANGE_LABEL: Record<
  SeriesRange,
  'sensors.range.24h' | 'sensors.range.7d' | 'sensors.range.90d'
> = {
  '24h': 'sensors.range.24h',
  '7d': 'sensors.range.7d',
  '90d': 'sensors.range.90d',
};

function SensorHistory({
  sensor,
  range,
  timeZone,
}: {
  sensor: Sensor;
  range: SeriesRange;
  timeZone: string;
}) {
  const series = useQuery({
    queryKey: [...SENSORS_KEY, 'readings', sensor.id, range],
    queryFn: () => api<SensorSeries>(`/sensors/${sensor.id}/readings?range=${range}`),
    refetchInterval: REFRESH_MS,
  });
  if (series.isError) {
    return (
      <p role="alert" className="text-sm text-destructive">
        {t('common.load_error')}
      </p>
    );
  }
  if (!series.data) return <p className="text-sm text-muted-foreground">{t('common.loading')}</p>;
  const summary = summarizeSeries(series.data.points);
  if (!summary) return <p className="text-sm text-muted-foreground">{t('sensors.no_history')}</p>;
  return (
    <figure className="grid gap-1">
      <Suspense fallback={<div className="h-40" />}>
        <SeriesChart
          points={series.data.points}
          range={range}
          from={series.data.from}
          to={series.data.to}
          unit={sensor.unit}
          timeZone={timeZone}
        />
      </Suspense>
      <figcaption className="text-sm text-muted-foreground">
        {t('sensors.summary', {
          range: t(RANGE_LABEL[range]),
          min: formatNumber(summary.min),
          avg: formatNumber(Number(summary.avg.toPrecision(4))),
          max: formatNumber(summary.max),
          unit: sensor.unit,
          count: summary.count,
        })}
      </figcaption>
    </figure>
  );
}

export function sensorsError(err: unknown): string {
  if (err instanceof ApiError && err.code === 'SENSOR_HAS_READINGS') {
    return t('sensors.has_readings');
  }
  if (err instanceof ApiError && err.code === 'ASSET_ARCHIVED') return t('sensors.asset_archived');
  return saveErrorMessage(err, t('sensors.key_taken'));
}

function SensorFormDialog({
  asset,
  sensor,
  onClose,
}: {
  asset: PanelAsset;
  sensor: Sensor | null;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [opId] = useState(newId);
  const [form, setForm] = useState<{ sensor_key: string; unit: string; kind: SensorKind }>({
    sensor_key: sensor?.sensor_key ?? '',
    unit: sensor?.unit ?? '',
    kind: sensor?.kind ?? 'gauge',
  });
  const [error, setError] = useState<string | null>(null);
  const fixed = sensor?.has_readings === true;

  const save = useMutation({
    mutationFn: () => {
      if (sensor) {
        const body: Record<string, unknown> = { version: sensor.version };
        if (form.unit.trim() !== sensor.unit) body.unit = form.unit;
        if (form.kind !== sensor.kind) body.kind = form.kind;
        return api<Sensor>(`/sensors/${sensor.id}`, { method: 'PATCH', body });
      }
      return api<Sensor>(`/assets/${asset.id}/sensors`, {
        method: 'POST',
        body: { op_id: opId, ...form },
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: SENSORS_KEY });
      onClose();
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === 'VERSION_CONFLICT') {
        void queryClient.invalidateQueries({ queryKey: SENSORS_KEY });
      }
      setError(sensorsError(err));
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    if (sensor && form.unit.trim() === sensor.unit && form.kind === sensor.kind) {
      onClose();
      return;
    }
    save.mutate();
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogTitle>
          {sensor
            ? t('sensors.edit_title', { key: sensor.sensor_key, asset: asset.code })
            : t('sensors.new_title', { asset: asset.code })}
        </DialogTitle>
        <DialogDescription>{t('sensors.body')}</DialogDescription>
        <form className="grid gap-4" onSubmit={submit} noValidate>
          <div className="grid gap-2">
            <Label htmlFor="sensor-key">{t('sensors.key')}</Label>
            <Input
              id="sensor-key"
              value={form.sensor_key}
              onChange={(e) => setForm({ ...form, sensor_key: e.target.value })}
              disabled={sensor !== null}
              aria-describedby="sensor-key-hint"
              autoCapitalize="none"
              required
            />
            <p id="sensor-key-hint" className="text-sm text-muted-foreground">
              {t('sensors.key_hint')}
            </p>
          </div>
          <div className="grid gap-2">
            <Label htmlFor="sensor-unit">{t('sensors.unit')}</Label>
            <Input
              id="sensor-unit"
              value={form.unit}
              onChange={(e) => setForm({ ...form, unit: e.target.value })}
              disabled={fixed}
              aria-describedby="sensor-unit-hint"
              maxLength={16}
              required
            />
            <p id="sensor-unit-hint" className="text-sm text-muted-foreground">
              {t('sensors.unit_hint')}
            </p>
          </div>
          <div className="grid gap-2">
            <Label htmlFor="sensor-kind">{t('sensors.kind')}</Label>
            <select
              id="sensor-kind"
              className={SELECT_CLASS}
              value={form.kind}
              onChange={(e) => setForm({ ...form, kind: e.target.value as SensorKind })}
              disabled={fixed}
            >
              {SENSOR_KINDS.map((kind) => (
                <option key={kind} value={kind}>
                  {t(`sensors.kind.${kind}`)}
                </option>
              ))}
            </select>
          </div>
          {fixed && <p className="text-sm text-muted-foreground">{t('sensors.fixed')}</p>}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            {!fixed && (
              <Button type="submit" disabled={save.isPending}>
                {save.isPending ? t('common.saving') : t('common.save')}
              </Button>
            )}
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function AssetSensorsPanel({ asset, timeZone }: { asset: PanelAsset; timeZone: string }) {
  const { user } = useSession();
  const queryClient = useQueryClient();
  const [showArchived, setShowArchived] = useState(false);
  const [dialog, setDialog] = useState<{ sensor: Sensor | null } | null>(null);
  const [reading, setReading] = useState<Sensor | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [range, setRange] = useState<SeriesRange>('24h');
  const path = `/assets/${asset.id}/sensors${showArchived ? '?include_archived=true' : ''}`;
  const list = useQuery({
    queryKey: [...SENSORS_KEY, 'asset', asset.id, showArchived],
    queryFn: () => api<ListResponse<Sensor>>(path),
    refetchInterval: REFRESH_MS,
  });
  // One request for the rules of all the asset's sensors; their states change with readings.
  const rules = useQuery({
    queryKey: [...RULES_KEY, 'asset', asset.id, showArchived],
    queryFn: () =>
      api<ListResponse<Rule>>(
        `/assets/${asset.id}/rules${showArchived ? '?include_archived=true' : ''}`,
      ),
    refetchInterval: REFRESH_MS,
  });
  const archive = useMutation({
    mutationFn: ({ sensor, archived }: { sensor: Sensor; archived: boolean }) =>
      api<Sensor>(`/sensors/${sensor.id}/${archived ? 'archive' : 'restore'}`, {
        method: 'POST',
      }),
    onSuccess: () => {
      setError(null);
      void queryClient.invalidateQueries({ queryKey: SENSORS_KEY });
      // Archiving a sensor resets its rules (B-97).
      void queryClient.invalidateQueries({ queryKey: RULES_KEY });
    },
    onError: (err) => setError(sensorsError(err)),
  });
  const manage = can(user, 'sensors.manage', { site_id: asset.site_id });
  // Staff read meters by hand (B-99).
  const mayRecord = can(user, 'meters.record', { site_id: asset.site_id }) && !asset.archived;
  const items = list.data?.items ?? [];

  return (
    <section className="mt-8" aria-labelledby="asset-sensors-title">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="asset-sensors-title" className="text-lg font-semibold">
          {t('sensors.asset_title')}
        </h2>
        {manage && !asset.archived && (
          <Button variant="outline" onClick={() => setDialog({ sensor: null })}>
            {t('sensors.add')}
          </Button>
        )}
      </div>
      <label className="mt-2 flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={showArchived}
          onChange={(e) => setShowArchived(e.target.checked)}
          className="size-4"
        />
        {t('common.show_archived')}
      </label>
      {items.length > 0 && (
        <fieldset className="mt-3 flex flex-wrap items-center gap-2">
          <legend className="sr-only">{t('sensors.range')}</legend>
          <span aria-hidden="true" className="text-sm font-medium">
            {t('sensors.range')}
          </span>
          {SERIES_RANGES.map((r) => (
            <Button
              key={r}
              type="button"
              size="sm"
              variant={r === range ? 'default' : 'outline'}
              aria-pressed={r === range}
              onClick={() => setRange(r)}
            >
              {t(RANGE_LABEL[r])}
            </Button>
          ))}
        </fieldset>
      )}
      {error && (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {error}
        </p>
      )}
      {list.isError && (
        <p role="alert" className="mt-2 text-destructive">
          {t('common.load_error')}
        </p>
      )}
      {list.data && items.length === 0 && (
        <p className="mt-2 text-muted-foreground">{t('sensors.asset_empty')}</p>
      )}
      {items.length > 0 && (
        <ul className="mt-2 grid gap-6">
          {items.map((s) => (
            <li key={s.id} className="grid gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="font-mono">{s.sensor_key}</span>
                  <span className="text-muted-foreground">
                    {s.unit} · {t(`sensors.kind.${s.kind}`)}
                  </span>
                  <span>
                    {s.last_value !== null && s.last_at !== null
                      ? `${t('sensors.latest')}: ${formatNumber(s.last_value)} ${s.unit}, ${formatInstant(s.last_at, timeZone)}`
                      : t('sensors.no_readings')}
                  </span>
                  {s.archived_at && (
                    <span className="text-muted-foreground">{t('common.archived')}</span>
                  )}
                </span>
                <span className="flex gap-2">
                  {mayRecord && s.kind === 'counter' && !s.archived_at && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setReading(s)}
                      aria-label={t('sensors.reading_add_to', { key: s.sensor_key })}
                    >
                      {t('sensors.reading_add')}
                    </Button>
                  )}
                  {manage && (
                    <>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setDialog({ sensor: s })}
                        aria-label={`${t('common.edit')} ${s.sensor_key}`}
                      >
                        {t('common.edit')}
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={archive.isPending}
                        onClick={() => archive.mutate({ sensor: s, archived: !s.archived_at })}
                        aria-label={`${s.archived_at ? t('common.restore') : t('common.archive')} ${s.sensor_key}`}
                      >
                        {s.archived_at ? t('common.restore') : t('common.archive')}
                      </Button>
                    </>
                  )}
                </span>
              </div>
              <SensorHistory sensor={s} range={range} timeZone={timeZone} />
              <SensorRules
                sensor={s}
                rules={(rules.data?.items ?? []).filter((r) => r.sensor_id === s.id)}
                manage={manage}
                canAdd={!asset.archived && !s.archived_at}
              />
            </li>
          ))}
        </ul>
      )}
      {dialog && (
        <SensorFormDialog asset={asset} sensor={dialog.sensor} onClose={() => setDialog(null)} />
      )}
      {reading && <MeterReadingDialog sensor={reading} onClose={() => setReading(null)} />}
    </section>
  );
}
