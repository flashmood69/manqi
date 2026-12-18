// A meter reading entered by hand (DECISIONS B-99): staff of the site type the value a counter
// shows, such as operating hours. The reading is taken as read when the dialog opened, so a
// retry stores it once. It drives the sensor's rules and meter PM like a device reading.

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { t } from '../../../shared/i18n/index.ts';
import type { Sensor } from '../../../shared/schemas/telemetry.ts';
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
import { formatNumber } from '../../lib/format.ts';

function readingError(err: unknown): string {
  if (err instanceof ApiError && err.code === 'METER_DECREASED') {
    return t('sensors.reading_lower', {
      latest: formatNumber(Number(err.details.latest)),
    });
  }
  return saveErrorMessage(err, t('common.error.generic'));
}

export function MeterReadingDialog({ sensor, onClose }: { sensor: Sensor; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [at] = useState(() => new Date().toISOString());
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (reading: number) =>
      api<Sensor>(`/sensors/${sensor.id}/readings`, {
        method: 'POST',
        body: { value: reading, at },
      }),
    onSuccess: () => {
      // The latest value, the chart, rule states and meter PM follow the reading.
      for (const key of [['sensors'], ['rules'], ['pm'], ['alerts'], ['work-orders']]) {
        void queryClient.invalidateQueries({ queryKey: key });
      }
      onClose();
    },
    onError: (err) => setError(readingError(err)),
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    const reading = value.trim() === '' ? Number.NaN : Number(value);
    if (!Number.isFinite(reading)) {
      setError(t('common.error.invalid'));
      return;
    }
    save.mutate(reading);
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogTitle>{t('sensors.reading_title', { key: sensor.sensor_key })}</DialogTitle>
        <DialogDescription>
          {sensor.last_value === null
            ? t('sensors.reading_body_first')
            : t('sensors.reading_body', {
                latest: `${formatNumber(sensor.last_value)} ${sensor.unit}`,
              })}
        </DialogDescription>
        <form className="grid gap-4" onSubmit={submit} noValidate>
          <div className="grid gap-2">
            <Label htmlFor="meter-reading">
              {t('sensors.reading_value', { unit: sensor.unit })}
            </Label>
            <Input
              id="meter-reading"
              type="number"
              inputMode="decimal"
              step="any"
              min={sensor.last_value ?? 0}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              required
            />
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending ? t('common.saving') : t('common.save')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
