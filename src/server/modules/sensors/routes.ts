// /api/v1/sensors and /api/v1/assets/:id/sensors (PRD IOT-01, IOT-02, PLT-04; DECISIONS B-89).
// Staff of a site read its sensors; its Admins and Managers change them (PRD §13 "Sensors and
// rules"). Each route first checks the action, then the service checks the site of the record;
// a sensor or asset of another site is reported as not found.

import type { FastifyInstance } from 'fastify';
import { idParamsSchema } from '../../../shared/schemas/common.ts';
import { importRequestSchema } from '../../../shared/schemas/import.ts';
import {
  assetSensorListQuerySchema,
  createSensorSchema,
  meterReadingSchema,
  SENSOR_COLUMNS,
  sensorListQuerySchema,
  sensorReadingsQuerySchema,
  updateSensorSchema,
} from '../../../shared/schemas/telemetry.ts';
import type { Db } from '../../db/connection.ts';
import { authorize } from '../../http/authorize.ts';
import { EXPORT_MAX_ROWS, sendExport } from '../../http/export.ts';
import { runImport } from '../../import/framework.ts';
import { IMPORT_BODY_LIMIT } from '../sites/routes.ts';
import { sensorsImporter } from './csv.ts';
import {
  createSensor,
  listAssetSensors,
  listSensors,
  recordMeterReading,
  sensorSeries,
  setSensorArchived,
  updateSensor,
} from './service.ts';

export async function sensorsRoutes(app: FastifyInstance, options: { db: Db }): Promise<void> {
  const { db } = options;

  app.get('/sensors', async (request, reply) => {
    const user = authorize(request, 'sensors.view');
    const query = sensorListQuerySchema.parse(request.query);
    const ctx = { db, now: request.now, user };
    if (!query.format) return listSensors(ctx, query);
    const { items } = await listSensors(ctx, { ...query, limit: EXPORT_MAX_ROWS, offset: 0 });
    // The CSV has exactly the import columns, so an export can be edited and imported again.
    return sendExport(reply, {
      now: request.now,
      name: 'sensors',
      context: { db, user, title: 'Sensors', query },
      format: query.format,
      items,
      csv: {
        header: [...SENSOR_COLUMNS],
        row: (s) => [s.asset_code, s.sensor_key, s.unit, s.kind],
      },
    });
  });

  // CSV import: Admins any site, Managers rows of their own sites (B-89).
  app.post('/sensors/import', { bodyLimit: IMPORT_BODY_LIMIT }, async (request) => {
    const user = authorize(request, 'sensors.manage');
    const body = importRequestSchema.parse(request.body);
    const { report } = await runImport({ db, now: request.now, user }, sensorsImporter, body);
    return report;
  });

  app.patch('/sensors/:id', async (request) => {
    const user = authorize(request, 'sensors.manage');
    const { id } = idParamsSchema.parse(request.params);
    const body = updateSensorSchema.parse(request.body);
    return updateSensor({ db, now: request.now, user }, id, body);
  });

  app.post('/sensors/:id/archive', async (request) => {
    const user = authorize(request, 'sensors.manage');
    const { id } = idParamsSchema.parse(request.params);
    return setSensorArchived({ db, now: request.now, user }, id, true);
  });

  app.post('/sensors/:id/restore', async (request) => {
    const user = authorize(request, 'sensors.manage');
    const { id } = idParamsSchema.parse(request.params);
    return setSensorArchived({ db, now: request.now, user }, id, false);
  });

  // A sensor's history for the asset page's charts (B-93).
  app.get('/sensors/:id/readings', async (request) => {
    const user = authorize(request, 'sensors.view');
    const { id } = idParamsSchema.parse(request.params);
    const { range } = sensorReadingsQuerySchema.parse(request.query);
    return sensorSeries({ db, now: request.now, user }, id, range);
  });

  // A meter reading entered by hand (B-99): staff of the site, counter sensors only.
  app.post('/sensors/:id/readings', async (request) => {
    const user = authorize(request, 'meters.record');
    const { id } = idParamsSchema.parse(request.params);
    const body = meterReadingSchema.parse(request.body);
    return recordMeterReading({ db, now: request.now, user }, id, body);
  });

  app.get('/assets/:id/sensors', async (request) => {
    const user = authorize(request, 'sensors.view');
    const { id } = idParamsSchema.parse(request.params);
    const query = assetSensorListQuerySchema.parse(request.query);
    return listAssetSensors({ db, now: request.now, user }, id, query);
  });

  app.post('/assets/:id/sensors', async (request, reply) => {
    const user = authorize(request, 'sensors.manage');
    const { id } = idParamsSchema.parse(request.params);
    const body = createSensorSchema.parse(request.body);
    const sensor = await createSensor({ db, now: request.now, user }, id, body);
    reply.status(201);
    return sensor;
  });
}
