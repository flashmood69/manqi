// M13 "done when" (PRD IOT-04–06; DECISIONS B-08, B-96–B-98): a gateway publishes readings, the
// rule fires once (one alert and one work order), more high readings add nothing, a normal
// reading clears the alert, and someone acknowledges it in the alert log.

import { expect, request as playwrightRequest, test } from '@playwright/test';
import { newId } from '../../src/shared/ids.ts';

test('readings fire a rule once, clear it, and the alert is acknowledged', async ({
  page,
}, testInfo) => {
  // Unique per project and run: the e2e database survives local re-runs.
  const run = `${testInfo.project.name
    .split('-')
    .map((w) => w[0])
    .join('')
    .toUpperCase()}${Date.now() % 1_000_000}`;
  const baseURL = testInfo.project.use.baseURL ?? 'http://localhost:3210';
  const headers = { origin: new URL(baseURL).origin };
  async function post<T = { id: string }>(url: string, data: unknown): Promise<T> {
    const res = await page.request.post(url, { headers, data });
    expect(res.status(), url).toBeLessThan(300);
    return (await res.json()) as T;
  }

  // The admin sets up a site, a pump with a vibration sensor and a rule, and a gateway key.
  const site = await post('/api/v1/sites', {
    op_id: newId(),
    code: `L${run}`,
    name: `Alert plant ${run}`,
    time_zone: 'UTC',
  });
  const assetCode = `PUMP-${run}`;
  const asset = await post('/api/v1/assets', {
    op_id: newId(),
    site_id: site.id,
    kind: 'equipment',
    code: assetCode,
    name: `Cooling pump ${run}`,
  });
  const sensor = await post(`/api/v1/assets/${asset.id}/sensors`, {
    op_id: newId(),
    sensor_key: 'vib',
    unit: 'mm/s',
    kind: 'gauge',
  });
  const ruleName = `Vibration high ${run}`;
  await post(`/api/v1/sensors/${sensor.id}/rules`, {
    op_id: newId(),
    name: ruleName,
    operator: '>',
    threshold: 8.5,
    action: 'alert_wo',
    wo_priority: 'high',
  });
  const { secret } = await post<{ secret: string }>('/api/v1/api-keys', {
    op_id: newId(),
    name: `Gateway ${run}`,
    site_ids: [site.id],
  });

  // The gateway has no session: a request with a session cookie is refused.
  // The runner would give it the project's signed-in state: start from an empty one.
  const gateway = await playwrightRequest.newContext({
    baseURL,
    storageState: { cookies: [], origins: [] },
  });
  const publish = async (vib: number) => {
    const res = await gateway.post('/api/v1/ingest', {
      headers: { authorization: `Bearer ${secret}` },
      data: { asset: assetCode, readings: { vib } },
    });
    expect(res.status(), await res.text()).toBe(200);
    expect(await res.json()).toMatchObject({ accepted: 1, rejected: [] });
  };
  try {
    await publish(9.1);
    await publish(9.4);
    await publish(9.8);

    const log = `/alerts?view=all&site_id=${site.id}`;
    await page.goto(log);
    await expect(page.getByText('1 alert', { exact: true })).toBeVisible();
    const row = page.getByRole('row', { name: new RegExp(ruleName) });
    await expect(row).toContainText('9.1 mm/s');
    await expect(row).toContainText('Active');
    const woLink = row.getByRole('link', { name: /^WO-\d{6}$/ });
    await expect(woLink).toBeVisible();
    const woNumber = (await woLink.textContent()) ?? '';

    // One work order for the asset, however many high readings arrived.
    const wos = await page.request.get(`/api/v1/work-orders?asset_id=${asset.id}`);
    expect(((await wos.json()) as { total: number }).total).toBe(1);

    // A normal reading clears the alert; it still waits to be acknowledged.
    await publish(3.2);
    await page.reload();
    await expect(row).not.toContainText('Active');
    await expect(page.getByText('1 alert', { exact: true })).toBeVisible();

    await row.getByRole('button', { name: `Acknowledge ${ruleName} on ${assetCode}` }).click();
    await expect(row).toContainText('E2E Admin');
    await expect(row.getByRole('button')).toHaveCount(0);

    // Nothing is left to acknowledge; the work order lists the alert that created it.
    await page.goto(`/alerts?site_id=${site.id}`);
    await expect(page.getByText('No alert is waiting to be acknowledged.')).toBeVisible();
    await page.goto(log);
    await page
      .getByRole('row', { name: new RegExp(ruleName) })
      .getByRole('link', { name: woNumber })
      .click();
    await expect(page.getByRole('heading', { name: 'Alerts' })).toBeVisible();
    await expect(page.getByText(/^Created by:/)).toBeVisible();
  } finally {
    await gateway.dispose();
  }
});
