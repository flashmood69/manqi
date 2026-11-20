// Sensor CSV import (PRD PLT-04; DECISIONS B-10, B-26, B-89). Columns `asset, sensor_key, unit,
// kind`; the natural key is the asset code + sensor key. Admins import for any site, Managers
// only for assets of their own sites (other rows are row errors, as in B-37 and B-65). The
// rules are the API's: no sensors on archived assets, a sensor with readings keeps its unit and
// kind. Archived sensors are updated and stay archived (B-26).

import { sql } from 'kysely';
import { z } from 'zod';
import { can } from '../../../shared/domain/permissions.ts';
import { newId } from '../../../shared/ids.ts';
import { codeSchema } from '../../../shared/schemas/common.ts';
import type { ImportRowError } from '../../../shared/schemas/import.ts';
import {
  SENSOR_COLUMNS,
  SENSOR_KINDS,
  type SensorKind,
  sensorKeySchema,
  sensorUnitSchema,
} from '../../../shared/schemas/telemetry.ts';
import { audit, changedFields, userActor } from '../../audit.ts';
import type { Importer, PlannedRow } from '../../import/framework.ts';
import { hasReadingsSql } from './service.ts';

const sensorRowSchema = z.object({
  asset: codeSchema,
  sensor_key: sensorKeySchema,
  unit: sensorUnitSchema,
  kind: z.string().trim().toLowerCase().pipe(z.enum(SENSOR_KINDS)),
});
type SensorRow = z.infer<typeof sensorRowSchema>;

type SensorPlan = {
  asset: { id: string; site_id: string; code: string };
  existing: {
    id: string;
    unit: string;
    kind: SensorKind;
    version: number;
  } | null;
};

export const sensorsImporter: Importer<SensorRow, SensorPlan, null> = {
  required: SENSOR_COLUMNS,
  optional: [],
  rowSchema: sensorRowSchema,
  key: (row) => `${row.asset}\n${row.sensor_key}`,
  keyColumn: 'sensor_key',
  lock: async (trx) => {
    await sql`lock table sensors in share row exclusive mode`.execute(trx);
  },
  plan: async (trx, ctx, rows) => {
    const codes = [...new Set(rows.map((r) => r.data.asset))];
    const assets =
      codes.length === 0
        ? []
        : await trx
            .selectFrom('assets')
            .select(['id', 'site_id', 'code', 'archived_at'])
            .where('code', 'in', codes)
            .execute();
    const assetByCode = new Map(assets.map((a) => [a.code, a]));
    const assetIds = assets.map((a) => a.id);
    // Locked like the API does, so no reading is inserted while the import decides.
    const sensors =
      assetIds.length === 0
        ? []
        : await trx
            .selectFrom('sensors as s')
            .select(['s.id', 's.asset_id', 's.sensor_key', 's.unit', 's.kind', 's.version'])
            .select(hasReadingsSql(sql.ref('s.id')).as('has_readings'))
            .where('s.asset_id', 'in', assetIds)
            .forUpdate()
            .execute();
    const sensorByKey = new Map(sensors.map((s) => [`${s.asset_id}\n${s.sensor_key}`, s]));

    return rows.map(({ row, data }): PlannedRow<SensorRow, SensorPlan> => {
      const fail = (column: string, message: string) => ({
        row,
        errors: [{ row, column, message }] as ImportRowError[],
      });
      const asset = assetByCode.get(data.asset);
      if (!asset) return fail('asset', 'unknown asset code');
      if (!can(ctx.user, 'sensors.manage', { site_id: asset.site_id })) {
        return fail('asset', 'you do not manage the sensors of this asset’s site');
      }
      if (asset.archived_at !== null) return fail('asset', 'the asset is archived');
      const sensor = sensorByKey.get(`${asset.id}\n${data.sensor_key}`) ?? null;
      const extra = {
        asset: { id: asset.id, site_id: asset.site_id, code: asset.code },
        existing: sensor,
      };
      if (!sensor) return { row, data, action: 'create', extra };
      const unitChanges = sensor.unit !== data.unit;
      const kindChanges = sensor.kind !== data.kind;
      if (sensor.has_readings && (unitChanges || kindChanges)) {
        return fail(
          unitChanges ? 'unit' : 'kind',
          'the sensor has readings, so its unit and kind cannot change',
        );
      }
      return { row, data, action: unitChanges || kindChanges ? 'update' : 'unchanged', extra };
    });
  },
  apply: async (trx, ctx, rows) => {
    const actor = { now: ctx.now, actor: userActor(ctx.user) };
    for (const { data, extra } of rows) {
      if (extra.existing === null) {
        const id = newId();
        await trx
          .insertInto('sensors')
          .values({
            id,
            site_id: extra.asset.site_id,
            asset_id: extra.asset.id,
            sensor_key: data.sensor_key,
            unit: data.unit,
            kind: data.kind,
            created_at: ctx.now,
            updated_at: ctx.now,
          })
          .execute();
        await audit(trx, actor, {
          action: 'sensor.create',
          entity_type: 'sensor',
          entity_id: id,
          site_id: extra.asset.site_id,
          details: {
            asset_id: extra.asset.id,
            asset_code: extra.asset.code,
            sensor_key: data.sensor_key,
            unit: data.unit,
            kind: data.kind,
            via: 'import',
          },
        });
      } else {
        const before = extra.existing;
        const changes = changedFields(before, { unit: data.unit, kind: data.kind });
        await trx
          .updateTable('sensors')
          .set({
            unit: data.unit,
            kind: data.kind,
            version: before.version + 1,
            updated_at: ctx.now,
          })
          .where('id', '=', before.id)
          .execute();
        await audit(trx, actor, {
          action: 'sensor.update',
          entity_type: 'sensor',
          entity_id: before.id,
          site_id: extra.asset.site_id,
          details: { sensor_key: data.sensor_key, changes, via: 'import' },
        });
      }
    }
    return null;
  },
};
