// M13 meter-based PM end to end (PRD PM-01, PM-02; DECISIONS B-99): on an asset with an
// operating-hours counter, a meter schedule is added in the browser and readings are entered by
// hand. pm.generate makes nothing below the due reading, exactly one work order once the meter
// passes it (however often it runs), and nothing more for later readings while it is open.

import { expect, test } from '@playwright/test';
import { createDb } from '../../src/server/db/connection.ts';
import { pmGenerateJob } from '../../src/server/jobs/pm-generate.ts';
import { newId } from '../../src/shared/ids.ts';
import { databaseUrl } from '../helpers/testDatabase.ts';

/** One run of pm.generate, as the server's scheduler runs it every minute (see pm.spec.ts). */
async function runPmGenerate(): Promise<void> {
  const db = createDb({ databaseUrl: databaseUrl('manqi_e2e'), onPoolError: () => undefined });
  const quiet = () => undefined;
  try {
    await pmGenerateJob.run({
      db,
      now: new Date(),
      log: { debug: quiet, info: quiet, warn: quiet, error: quiet },
    });
  } finally {
    await db.destroy();
  }
}

test('a meter schedule generates one work order once the hours pass the due reading', async ({
  page,
}, testInfo) => {
  // Unique per project and run: the e2e database survives local re-runs.
  const run = `${testInfo.project.name
    .split('-')
    .map((w) => w[0])
    .join('')
    .toUpperCase()}${Date.now() % 1_000_000}`;
  const headers = {
    origin: new URL(testInfo.project.use.baseURL ?? 'http://localhost:3210').origin,
  };
  async function post(url: string, data: Record<string, unknown>): Promise<{ id: string }> {
    const res = await page.request.post(url, { headers, data });
    expect(res.status(), `${url}: ${await res.text()}`).toBeLessThan(300);
    return (await res.json()) as { id: string };
  }

  // The admin prepares a site, a compressor with an hours counter and a service template.
  const site = await post('/api/v1/sites', {
    op_id: newId(),
    code: `MT${run}`,
    name: `Meter plant ${run}`,
    time_zone: 'UTC',
  });
  const assetCode = `COMP-${run}`;
  const asset = await post('/api/v1/assets', {
    op_id: newId(),
    site_id: site.id,
    kind: 'equipment',
    code: assetCode,
    name: `Air compressor ${run}`,
  });
  await post(`/api/v1/assets/${asset.id}/sensors`, {
    op_id: newId(),
    sensor_key: 'hours',
    unit: 'h',
    kind: 'counter',
  });
  const templateName = `Compressor 500 h service ${run}`;
  await post('/api/v1/pm-templates', { op_id: newId(), name: templateName, estimated_minutes: 90 });

  await page.goto(`/assets/${asset.id}`);
  const sensors = page.getByRole('region', { name: 'Sensors' });
  const pm = page.getByRole('region', { name: 'Preventive maintenance' });

  /** Types a reading of the hours meter in the Sensors panel. */
  async function enterReading(value: string): Promise<void> {
    await sensors.getByRole('button', { name: 'Enter a reading of hours' }).click();
    const dialog = page.getByRole('dialog', { name: 'Reading of hours' });
    await dialog.getByLabel('Reading (h)').fill(value);
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toBeHidden();
  }

  // 1. The meter's first reading.
  await enterReading('1320');
  await expect(sensors.getByText(/Latest: 1,320 h/)).toBeVisible();

  // 2. A meter schedule: every 500 h, first due at 1,500 h.
  await pm.getByRole('button', { name: 'Add schedule' }).click();
  const dialog = page.getByRole('dialog', { name: 'New PM schedule' });
  await dialog.getByLabel(/^Meter/).check();
  await dialog.getByLabel('Template').selectOption({ label: templateName });
  await dialog.getByLabel('Meter', { exact: true }).selectOption({ label: 'hours (h)' });
  await expect(dialog.getByText(/The meter reads 1,320 h now\./)).toBeVisible();
  await dialog.getByLabel('Every (h)').fill('500');
  await dialog.getByLabel('First due reading (h)').fill('1500');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();
  await expect(pm.getByText('Every 500 h · fixed readings')).toBeVisible();
  await expect(pm.getByText('at 1,500 h (now 1,320 h)')).toBeVisible();

  async function generatedWork() {
    const res = await page.request.get(`/api/v1/work-orders?asset_id=${asset.id}&limit=50`);
    return ((await res.json()) as { items: { title: string; kind: string }[] }).items;
  }

  // 3. Below the due reading: nothing.
  await runPmGenerate();
  expect(await generatedWork()).toEqual([]);

  // 4. Past it: one preventive work order, however often the job runs.
  await enterReading('1502');
  await runPmGenerate();
  await runPmGenerate();
  const work = await generatedWork();
  expect(work).toEqual([expect.objectContaining({ title: templateName, kind: 'preventive' })]);

  // 5. A later reading while the work is open adds nothing; the next due reading moved on.
  await enterReading('2010');
  await runPmGenerate();
  expect(await generatedWork()).toHaveLength(1);
  await page.reload();
  await expect(pm.getByText('at 2,000 h (now 2,010 h)')).toBeVisible();
});
