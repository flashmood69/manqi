// Every migration, in order. Register each new `NNNN_short_name.ts` file here
// (an explicit list instead of a folder scan: no dynamic imports of file paths).

import type { Migration } from 'kysely/migration';
import * as m0001 from './0001_platform.ts';
import * as m0002 from './0002_identity.ts';
import * as m0003 from './0003_op_ids.ts';
import * as m0004 from './0004_api_key_op_id.ts';
import * as m0005 from './0005_assets.ts';
import * as m0006 from './0006_work.ts';
import * as m0007 from './0007_site_portal.ts';
import * as m0008 from './0008_wo_photos.ts';
import * as m0009 from './0009_labor_checklist_results.ts';
import * as m0010 from './0010_failure_codes.ts';
import * as m0011 from './0011_parent_wo.ts';
import * as m0012 from './0012_wo_asset_idx.ts';
import * as m0013 from './0013_pm.ts';
import * as m0014 from './0014_inventory.ts';
import * as m0015 from './0015_low_stock.ts';
import * as m0016 from './0016_notifications.ts';
import * as m0017 from './0017_push.ts';
import * as m0018 from './0018_sync_ops.ts';
import * as m0019 from './0019_telemetry.ts';
import * as m0020 from './0020_rollup_pending.ts';
import * as m0021 from './0021_rules.ts';
import * as m0022 from './0022_meter_pm.ts';
import * as m0023 from './0023_backup_notifications.ts';
import * as m0024 from './0024_oidc.ts';
import * as m0025 from './0025_user_locale.ts';
import * as m0026 from './0026_more_locales.ts';

export const migrations: Record<string, Migration> = {
  '0001_platform': m0001,
  '0002_identity': m0002,
  '0003_op_ids': m0003,
  '0004_api_key_op_id': m0004,
  '0005_assets': m0005,
  '0006_work': m0006,
  '0007_site_portal': m0007,
  '0008_wo_photos': m0008,
  '0009_labor_checklist_results': m0009,
  '0010_failure_codes': m0010,
  '0011_parent_wo': m0011,
  '0012_wo_asset_idx': m0012,
  '0013_pm': m0013,
  '0014_inventory': m0014,
  '0015_low_stock': m0015,
  '0016_notifications': m0016,
  '0017_push': m0017,
  '0018_sync_ops': m0018,
  '0019_telemetry': m0019,
  '0020_rollup_pending': m0020,
  '0021_rules': m0021,
  '0022_meter_pm': m0022,
  '0023_backup_notifications': m0023,
  '0024_oidc': m0024,
  '0025_user_locale': m0025,
  '0026_more_locales': m0026,
};
