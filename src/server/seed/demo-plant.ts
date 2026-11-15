// Demo plant for `npm run seed` (DECISIONS B-23, B-30, B-37): two invented sites, a demo
// vocabulary of lookups, asset types with custom fields and an asset tree. Every name, code and
// maker here is invented; nothing comes from a real organization.
//
// Loads only into an installation without assets, demo sites or demo asset types; lookups that
// already exist (same category and code) are kept as they are. Everything is written in one
// transaction and audited as a system action.

import { checkPlacement, searchText } from '../../shared/domain/assets.ts';
import { customFieldsSchema, type FieldDef } from '../../shared/domain/custom-fields.ts';
import { newId } from '../../shared/ids.ts';
import type { AssetKind, AssetStatus } from '../../shared/schemas/assets.ts';
import type { LookupCategory } from '../../shared/schemas/lookups.ts';
import { audit } from '../audit.ts';
import type { Db } from '../db/connection.ts';

type SeedSite = { code: string; name: string; time_zone: string };

type SeedType = {
  code: string;
  name: string;
  /** Code of a `work_category` lookup. */
  category: string;
  fields: FieldDef[];
};

type SeedAsset = {
  code: string;
  name: string;
  kind: AssetKind;
  /** Asset type code. */
  type?: string;
  /** Criticality code. */
  criticality?: string;
  status?: AssetStatus;
  cf?: Record<string, unknown>;
  children?: SeedAsset[];
};

export const DEMO_SITES: SeedSite[] = [
  { code: 'RIVERSIDE', name: 'Riverside Plant', time_zone: 'Europe/Rome' },
  { code: 'HILLSIDE', name: 'Hillside Warehouse', time_zone: 'Europe/Berlin' },
];

export const DEMO_LOOKUPS: Record<LookupCategory, Array<[code: string, label: string]>> = {
  criticality: [
    ['A', 'A – Stops production or safety'],
    ['B', 'B – Reduces production'],
    ['C', 'C – No production impact'],
  ],
  work_category: [
    ['MECHANICAL', 'Mechanical'],
    ['ELECTRICAL', 'Electrical'],
    ['PLUMBING', 'Plumbing'],
    ['HVAC', 'Heating and ventilation'],
    ['BUILDING', 'Building'],
    ['CLEANING', 'Cleaning'],
    ['IT', 'IT'],
    ['OTHER', 'Other'],
  ],
  failure_problem: [
    ['LEAK', 'Leak'],
    ['NOISE', 'Abnormal noise'],
    ['VIBRATION', 'Vibration'],
    ['OVERHEAT', 'Overheating'],
    ['NO-START', 'Does not start'],
    ['TRIP', 'Trips or stops'],
  ],
  failure_cause: [
    ['WEAR', 'Wear'],
    ['MISALIGNMENT', 'Misalignment'],
    ['LUBRICATION', 'Lack of lubrication'],
    ['ELECTRICAL', 'Electrical fault'],
    ['CONTAMINATION', 'Contamination'],
    ['OPERATION', 'Operating error'],
  ],
  failure_remedy: [
    ['REPLACE', 'Part replaced'],
    ['REPAIR', 'Repaired'],
    ['ADJUST', 'Adjusted'],
    ['LUBRICATE', 'Lubricated'],
    ['CLEAN', 'Cleaned'],
    ['RESET', 'Reset'],
  ],
  labor_category: [
    ['MECHANIC', 'Mechanic'],
    ['ELECTRICIAN', 'Electrician'],
    ['CONTRACTOR', 'Contractor'],
  ],
  unit: [
    ['PCS', 'Pieces'],
    ['L', 'Litres'],
    ['KG', 'Kilograms'],
    ['M', 'Metres'],
    ['H', 'Hours'],
  ],
};

const serial: FieldDef = { key: 'serial_no', label: 'Serial number', type: 'text', required: true };
const powerKw: FieldDef = { key: 'power_kw', label: 'Power (kW)', type: 'number', required: false };
const installedOn: FieldDef = {
  key: 'installed_on',
  label: 'Installed',
  type: 'date',
  required: false,
};
const maker = (options: string[]): FieldDef => ({
  key: 'manufacturer',
  label: 'Manufacturer',
  type: 'select',
  required: false,
  options,
});

export const DEMO_TYPES: SeedType[] = [
  {
    code: 'PUMP',
    name: 'Pump',
    category: 'MECHANICAL',
    fields: [
      maker(['Aquaflo', 'Hydrona', 'Pumpex']),
      serial,
      powerKw,
      { key: 'flow_m3h', label: 'Flow (m³/h)', type: 'number', required: false },
      installedOn,
    ],
  },
  {
    code: 'MOTOR',
    name: 'Electric motor',
    category: 'ELECTRICAL',
    fields: [
      maker(['Voltra', 'Motiva']),
      serial,
      powerKw,
      { key: 'rpm', label: 'Speed (rpm)', type: 'number', required: false },
    ],
  },
  {
    code: 'COMPRESSOR',
    name: 'Air compressor',
    category: 'MECHANICAL',
    fields: [
      maker(['Airtek', 'Kompra']),
      serial,
      powerKw,
      { key: 'pressure_bar', label: 'Pressure (bar)', type: 'number', required: false },
      { key: 'warranty_until', label: 'Warranty until', type: 'date', required: false },
    ],
  },
  {
    code: 'CONVEYOR',
    name: 'Conveyor',
    category: 'MECHANICAL',
    fields: [
      { key: 'length_m', label: 'Length (m)', type: 'number', required: false },
      {
        key: 'belt',
        label: 'Belt',
        type: 'select',
        required: false,
        options: ['Flat belt', 'Modular belt', 'Rollers'],
      },
    ],
  },
  {
    code: 'BOILER',
    name: 'Boiler',
    category: 'PLUMBING',
    fields: [
      serial,
      { key: 'output_kw', label: 'Output (kW)', type: 'number', required: false },
      {
        key: 'fuel',
        label: 'Fuel',
        type: 'select',
        required: false,
        options: ['Natural gas', 'Oil'],
      },
    ],
  },
  {
    code: 'AHU',
    name: 'Air handling unit',
    category: 'HVAC',
    fields: [
      serial,
      { key: 'airflow_m3h', label: 'Airflow (m³/h)', type: 'number', required: false },
      {
        key: 'filter_class',
        label: 'Filter class',
        type: 'select',
        required: false,
        options: ['G4', 'F7', 'F9'],
      },
    ],
  },
  {
    code: 'FORKLIFT',
    name: 'Forklift',
    category: 'MECHANICAL',
    fields: [
      maker(['Liftmaster', 'Carrion']),
      serial,
      { key: 'capacity_kg', label: 'Capacity (kg)', type: 'number', required: false },
      {
        key: 'drive',
        label: 'Drive',
        type: 'select',
        required: false,
        options: ['Electric', 'LPG', 'Diesel'],
      },
      { key: 'next_inspection_on', label: 'Next inspection', type: 'date', required: false },
    ],
  },
  {
    code: 'CHARGER',
    name: 'Battery charger',
    category: 'ELECTRICAL',
    fields: [serial, { key: 'output_v', label: 'Output (V)', type: 'number', required: false }],
  },
];

const motor = (code: string, name: string, powerKw: number, sn: string): SeedAsset => ({
  code,
  name,
  kind: 'component',
  type: 'MOTOR',
  cf: { manufacturer: 'Voltra', serial_no: sn, power_kw: powerKw, rpm: 1450 },
});

const RIVERSIDE: SeedAsset[] = [
  {
    code: 'RV-B1',
    name: 'Main building',
    kind: 'location',
    children: [
      {
        code: 'RV-B1-UTIL',
        name: 'Utilities room',
        kind: 'location',
        children: [
          {
            code: 'RV-CMP-01',
            name: 'Air compressor 1',
            kind: 'equipment',
            type: 'COMPRESSOR',
            criticality: 'A',
            cf: {
              manufacturer: 'Airtek',
              serial_no: 'AT-55-10231',
              power_kw: 55,
              pressure_bar: 8,
              warranty_until: '2027-06-30',
            },
            children: [
              motor('RV-CMP-01-M', 'Compressor 1 drive motor', 55, 'VM-5501'),
              { code: 'RV-CMP-01-DRY', name: 'Compressor 1 air dryer', kind: 'component' },
            ],
          },
          {
            code: 'RV-CMP-02',
            name: 'Air compressor 2',
            kind: 'equipment',
            type: 'COMPRESSOR',
            criticality: 'B',
            status: 'degraded',
            cf: { manufacturer: 'Kompra', serial_no: 'KP-37-884', power_kw: 37, pressure_bar: 8 },
            children: [motor('RV-CMP-02-M', 'Compressor 2 drive motor', 37, 'VM-3702')],
          },
          {
            code: 'RV-CWP-01',
            name: 'Cooling water pump 1',
            kind: 'equipment',
            type: 'PUMP',
            criticality: 'A',
            cf: {
              manufacturer: 'Aquaflo',
              serial_no: 'AQ-2019-0412',
              power_kw: 15,
              flow_m3h: 120,
              installed_on: '2019-04-12',
            },
            children: [motor('RV-CWP-01-M', 'Cooling pump 1 motor', 15, 'VM-1503')],
          },
          {
            code: 'RV-CWP-02',
            name: 'Cooling water pump 2',
            kind: 'equipment',
            type: 'PUMP',
            criticality: 'B',
            cf: { manufacturer: 'Aquaflo', serial_no: 'AQ-2019-0413', power_kw: 15, flow_m3h: 120 },
          },
        ],
      },
      {
        code: 'RV-B1-BOIL',
        name: 'Boiler room',
        kind: 'location',
        children: [
          {
            code: 'RV-BLR-01',
            name: 'Steam boiler',
            kind: 'equipment',
            type: 'BOILER',
            criticality: 'A',
            cf: { serial_no: 'SB-2016-77', output_kw: 1200, fuel: 'Natural gas' },
            children: [
              { code: 'RV-BLR-01-BRN', name: 'Boiler burner', kind: 'component', criticality: 'A' },
              {
                code: 'RV-BLR-01-FWP',
                name: 'Boiler feed water pump',
                kind: 'component',
                type: 'PUMP',
                criticality: 'A',
                cf: { manufacturer: 'Hydrona', serial_no: 'HY-FW-3310', power_kw: 7.5 },
              },
            ],
          },
          { code: 'RV-WTS-01', name: 'Water softener', kind: 'equipment', criticality: 'B' },
        ],
      },
      {
        code: 'RV-B1-HALL',
        name: 'Production hall',
        kind: 'location',
        children: [
          {
            code: 'RV-L1',
            name: 'Line 1 – Mixing',
            kind: 'equipment',
            criticality: 'A',
            children: [
              {
                code: 'RV-L1-MIX',
                name: 'Batch mixer',
                kind: 'equipment',
                criticality: 'A',
                children: [
                  motor('RV-L1-MIX-M', 'Mixer agitator motor', 22, 'VM-2210'),
                  { code: 'RV-L1-MIX-GB', name: 'Mixer gearbox', kind: 'component' },
                ],
              },
              {
                code: 'RV-L1-TP',
                name: 'Transfer pump',
                kind: 'equipment',
                type: 'PUMP',
                criticality: 'B',
                cf: { manufacturer: 'Pumpex', serial_no: 'PX-TR-118', power_kw: 4, flow_m3h: 25 },
              },
              {
                code: 'RV-L1-CV1',
                name: 'Line 1 infeed conveyor',
                kind: 'equipment',
                type: 'CONVEYOR',
                criticality: 'B',
                cf: { length_m: 12.5, belt: 'Flat belt' },
                children: [motor('RV-L1-CV1-M', 'Infeed conveyor motor', 2.2, 'VM-0221')],
              },
            ],
          },
          {
            code: 'RV-L2',
            name: 'Line 2 – Filling',
            kind: 'equipment',
            criticality: 'A',
            children: [
              {
                code: 'RV-L2-FIL',
                name: 'Bottle filler',
                kind: 'equipment',
                criticality: 'A',
                status: 'down',
                children: [
                  {
                    code: 'RV-L2-FIL-DP',
                    name: 'Filler dosing pump',
                    kind: 'component',
                    type: 'PUMP',
                    cf: { manufacturer: 'Hydrona', serial_no: 'HY-DP-0907', power_kw: 1.1 },
                  },
                  { code: 'RV-L2-FIL-CAP', name: 'Capping head', kind: 'component' },
                ],
              },
              { code: 'RV-L2-LAB', name: 'Labeller', kind: 'equipment', criticality: 'B' },
              {
                code: 'RV-L2-CV1',
                name: 'Line 2 outfeed conveyor',
                kind: 'equipment',
                type: 'CONVEYOR',
                criticality: 'B',
                cf: { length_m: 18, belt: 'Modular belt' },
                children: [motor('RV-L2-CV1-M', 'Outfeed conveyor motor', 3, 'VM-0302')],
              },
              { code: 'RV-L2-PAL', name: 'Palletiser', kind: 'equipment', criticality: 'B' },
            ],
          },
        ],
      },
      {
        code: 'RV-B1-ROOF',
        name: 'Main building roof',
        kind: 'location',
        children: [
          {
            code: 'RV-AHU-01',
            name: 'Air handling unit 1',
            kind: 'equipment',
            type: 'AHU',
            criticality: 'B',
            cf: { serial_no: 'AH-14-201', airflow_m3h: 18000, filter_class: 'F7' },
            children: [
              motor('RV-AHU-01-M', 'AHU 1 supply fan motor', 11, 'VM-1104'),
              { code: 'RV-AHU-01-FLT', name: 'AHU 1 filter section', kind: 'component' },
            ],
          },
          {
            code: 'RV-AHU-02',
            name: 'Air handling unit 2',
            kind: 'equipment',
            type: 'AHU',
            criticality: 'C',
            cf: { serial_no: 'AH-14-202', airflow_m3h: 9000, filter_class: 'G4' },
          },
        ],
      },
    ],
  },
  {
    code: 'RV-B2',
    name: 'Office building',
    kind: 'location',
    children: [
      {
        code: 'RV-B2-F0',
        name: 'Office ground floor',
        kind: 'location',
        children: [
          { code: 'RV-LIFT-01', name: 'Passenger lift', kind: 'equipment', criticality: 'B' },
          { code: 'RV-FAP-01', name: 'Fire alarm panel', kind: 'equipment', criticality: 'A' },
        ],
      },
      {
        code: 'RV-B2-F1',
        name: 'Office first floor',
        kind: 'location',
        children: [
          {
            code: 'RV-B2-F1-KIT',
            name: 'Kitchenette',
            kind: 'location',
            children: [
              { code: 'RV-DW-01', name: 'Dishwasher', kind: 'equipment', criticality: 'C' },
            ],
          },
        ],
      },
    ],
  },
  {
    code: 'RV-YARD',
    name: 'Yard',
    kind: 'location',
    children: [
      { code: 'RV-GATE-01', name: 'Main gate', kind: 'equipment', criticality: 'B' },
      {
        code: 'RV-WWP-01',
        name: 'Waste water pump station',
        kind: 'equipment',
        type: 'PUMP',
        criticality: 'B',
        status: 'degraded',
        cf: { manufacturer: 'Pumpex', serial_no: 'PX-WW-0045', power_kw: 5.5, flow_m3h: 40 },
      },
    ],
  },
];

const forklift = (n: number, status?: AssetStatus): SeedAsset => ({
  code: `HS-FL-0${n}`,
  name: `Forklift ${n}`,
  kind: 'equipment',
  type: 'FORKLIFT',
  criticality: 'B',
  ...(status ? { status } : {}),
  cf: {
    manufacturer: n % 2 === 0 ? 'Carrion' : 'Liftmaster',
    serial_no: `FL-${2020 + n}-${100 + n}`,
    capacity_kg: 1600,
    drive: 'Electric',
    next_inspection_on: `2027-0${n}-15`,
  },
});

const HILLSIDE: SeedAsset[] = [
  {
    code: 'HS-WH',
    name: 'Warehouse',
    kind: 'location',
    children: [
      {
        code: 'HS-DOCK',
        name: 'Loading docks',
        kind: 'location',
        children: [
          ...[1, 2, 3, 4].map(
            (n): SeedAsset => ({
              code: `HS-DOOR-0${n}`,
              name: `Dock door ${n}`,
              kind: 'equipment',
              criticality: 'B',
              ...(n === 3 ? { status: 'down' as const } : {}),
            }),
          ),
          ...[1, 2].map(
            (n): SeedAsset => ({
              code: `HS-LEV-0${n}`,
              name: `Dock leveller ${n}`,
              kind: 'equipment',
              criticality: 'B',
            }),
          ),
        ],
      },
      {
        code: 'HS-RACK',
        name: 'Racking area',
        kind: 'location',
        children: ['A', 'B', 'C'].map(
          (row): SeedAsset => ({
            code: `HS-RACK-${row}`,
            name: `Pallet racking row ${row}`,
            kind: 'equipment',
            criticality: 'C',
          }),
        ),
      },
      {
        code: 'HS-CHG',
        name: 'Charging room',
        kind: 'location',
        children: [1, 2, 3].map(
          (n): SeedAsset => ({
            code: `HS-CHG-0${n}`,
            name: `Battery charger ${n}`,
            kind: 'equipment',
            type: 'CHARGER',
            criticality: 'C',
            cf: { serial_no: `BC-48-${310 + n}`, output_v: 48 },
          }),
        ),
      },
      forklift(1),
      forklift(2),
      forklift(3, 'down'),
      forklift(4),
    ],
  },
  {
    code: 'HS-OFF',
    name: 'Warehouse office',
    kind: 'location',
    children: [
      {
        code: 'HS-AHU-01',
        name: 'Office air handling unit',
        kind: 'equipment',
        type: 'AHU',
        criticality: 'C',
        cf: { serial_no: 'AH-19-033', airflow_m3h: 2500, filter_class: 'G4' },
      },
    ],
  },
];

export const DEMO_ASSETS: Record<string, SeedAsset[]> = { RIVERSIDE, HILLSIDE };

export type SeedResult =
  | { loaded: true; sites: number; lookups: number; asset_types: number; assets: number }
  | { loaded: false; reason: string };

/** The demo plant; see the file comment for when it loads. `now` is the CLI's clock. */
export async function loadDemoPlant(db: Db, now: Date): Promise<SeedResult> {
  return db.transaction().execute(async (trx) => {
    const ctx = { now, actor: { type: 'system' as const } };
    const anyAsset = await trx.selectFrom('assets').select('id').limit(1).executeTakeFirst();
    if (anyAsset) {
      return { loaded: false, reason: 'the installation already has assets' };
    }
    const siteCodes = DEMO_SITES.map((s) => s.code);
    const takenSite = await trx
      .selectFrom('sites')
      .select('code')
      .where('code', 'in', siteCodes)
      .executeTakeFirst();
    if (takenSite) return { loaded: false, reason: `a site with code ${takenSite.code} exists` };
    const takenType = await trx
      .selectFrom('asset_types')
      .select('code')
      .where(
        'code',
        'in',
        DEMO_TYPES.map((ty) => ty.code),
      )
      .executeTakeFirst();
    if (takenType) {
      return { loaded: false, reason: `an asset type with code ${takenType.code} exists` };
    }

    // Sites.
    const siteId = new Map<string, string>();
    for (const site of DEMO_SITES) {
      const id = newId();
      siteId.set(site.code, id);
      await trx
        .insertInto('sites')
        .values({ id, ...site, created_at: now, updated_at: now })
        .execute();
      await audit(trx, ctx, {
        action: 'site.create',
        entity_type: 'site',
        entity_id: id,
        site_id: id,
        details: { ...site, via: 'seed' },
      });
    }

    // Lookups: existing entries (same category and code) are kept.
    let lookups = 0;
    for (const [category, entries] of Object.entries(DEMO_LOOKUPS) as Array<
      [LookupCategory, Array<[string, string]>]
    >) {
      for (const [index, [code, label]] of entries.entries()) {
        const row = await trx
          .insertInto('lookups')
          .values({
            id: newId(),
            category,
            code,
            label,
            sort_order: index + 1,
            created_at: now,
            updated_at: now,
          })
          .onConflict((oc) => oc.columns(['category', 'code']).doNothing())
          .returning('id')
          .executeTakeFirst();
        if (!row) continue;
        lookups++;
        await audit(trx, ctx, {
          action: 'lookup.create',
          entity_type: 'lookup',
          entity_id: row.id,
          details: { category, code, label, sort_order: index + 1, via: 'seed' },
        });
      }
    }
    const lookupRows = await trx.selectFrom('lookups').select(['id', 'category', 'code']).execute();
    const lookupId = (category: LookupCategory, code: string) => {
      const found = lookupRows.find((l) => l.category === category && l.code === code);
      if (!found) throw new Error(`demo data: no ${category} lookup ${code}`);
      return found.id;
    };

    // Asset types.
    const types = new Map<string, { id: string; fields: FieldDef[] }>();
    for (const type of DEMO_TYPES) {
      const id = newId();
      const categoryId = lookupId('work_category', type.category);
      types.set(type.code, { id, fields: type.fields });
      await trx
        .insertInto('asset_types')
        .values({
          id,
          code: type.code,
          name: type.name,
          field_defs: JSON.stringify(type.fields),
          default_work_category_id: categoryId,
          created_at: now,
          updated_at: now,
        })
        .execute();
      await audit(trx, ctx, {
        action: 'asset_type.create',
        entity_type: 'asset_type',
        entity_id: id,
        details: {
          code: type.code,
          name: type.name,
          field_defs: type.fields,
          default_work_category_id: categoryId,
          via: 'seed',
        },
      });
    }

    // Assets, parents first, checked with the same rules as the API (B-32, B-33).
    let assets = 0;
    const insertTree = async (
      site: string,
      list: SeedAsset[],
      parent: { id: string; kind: AssetKind } | null,
    ): Promise<void> => {
      for (const a of list) {
        const id = newId();
        const type = a.type ? types.get(a.type) : undefined;
        if (a.type && !type) throw new Error(`demo data: unknown asset type ${a.type}`);
        const problem = checkPlacement({
          asset: { id, site_id: site, kind: a.kind },
          parent: parent && { id: parent.id, site_id: site, kind: parent.kind, archived: false },
          parentAncestorIds: [],
          childKinds: [],
        });
        if (problem) throw new Error(`demo data: ${a.code} ${problem}`);
        const customFields = customFieldsSchema(type?.fields ?? []).parse(a.cf ?? {});
        const criticalityId = a.criticality ? lookupId('criticality', a.criticality) : null;
        await trx
          .insertInto('assets')
          .values({
            id,
            site_id: site,
            parent_id: parent?.id ?? null,
            kind: a.kind,
            type_id: type?.id ?? null,
            code: a.code,
            name: a.name,
            status: a.status ?? 'operational',
            criticality_id: criticalityId,
            custom_fields: JSON.stringify(customFields),
            search_text: searchText(a.code, a.name, customFields),
            created_at: now,
            updated_at: now,
          })
          .execute();
        await audit(trx, ctx, {
          action: 'asset.create',
          entity_type: 'asset',
          entity_id: id,
          site_id: site,
          details: {
            code: a.code,
            name: a.name,
            kind: a.kind,
            parent_id: parent?.id ?? null,
            type_id: type?.id ?? null,
            criticality_id: criticalityId,
            status: a.status ?? 'operational',
            custom_fields: customFields,
            via: 'seed',
          },
        });
        assets++;
        if (a.children) await insertTree(site, a.children, { id, kind: a.kind });
      }
    };
    for (const [code, list] of Object.entries(DEMO_ASSETS)) {
      await insertTree(siteId.get(code) as string, list, null);
    }

    return {
      loaded: true,
      sites: DEMO_SITES.length,
      lookups,
      asset_types: DEMO_TYPES.length,
      assets,
    };
  });
}
