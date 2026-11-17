// M10 in-app QR scan (IMPLEMENTATION_PLAN.md; PRD MOB-04; DECISIONS B-20, B-27, B-78). Chromium
// gets a fake camera that films a ManQI label: the scanner reads it and opens the asset. On
// Linux (CI) Chromium has no native BarcodeDetector, so this runs the WebAssembly ponyfill
// under the real Content-Security-Policy. WebKit has no fake camera: there only typing the code
// is tested.

import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import QRCode from 'qrcode';
import { newId } from '../../src/shared/ids.ts';

// Known before the browser starts, because the fake camera is a launch option.
const CODE = `SCAN-${Date.now() % 1_000_000}-${process.pid}`;
const LABEL = `https://report.example.test/a/${CODE.toLowerCase()}?k=AAAAAAAAAAAAAAAA`;
const VIDEO = path.join(tmpdir(), `manqi-e2e-label-${process.pid}.y4m`);

/** A few frames of a 640 × 480 Y4M video (what Chromium's fake camera plays) showing `text`. */
function writeQrVideo(file: string, text: string): void {
  const width = 640;
  const height = 480;
  const modules = QRCode.create(text, { errorCorrectionLevel: 'M' }).modules;
  const scale = 10;
  const side = (modules.size + 8) * scale; // 4 modules of quiet zone around the code
  const left = (width - side) / 2;
  const top = (height - side) / 2;
  const luma = Buffer.alloc(width * height, 235);
  for (let y = 0; y < modules.size * scale; y++) {
    for (let x = 0; x < modules.size * scale; x++) {
      if (modules.get(Math.floor(y / scale), Math.floor(x / scale))) {
        luma[(top + 4 * scale + y) * width + left + 4 * scale + x] = 16;
      }
    }
  }
  const chroma = Buffer.alloc((width / 2) * (height / 2) * 2, 128);
  const frame = Buffer.concat([Buffer.from('FRAME\n'), luma, chroma]);
  const header = Buffer.from(`YUV4MPEG2 W${width} H${height} F10:1 Ip A1:1 C420jpeg\n`);
  writeFileSync(file, Buffer.concat([header, frame, frame, frame]));
}

writeQrVideo(VIDEO, LABEL);

// Chromium only: WebKit does not start with these launch flags (and has no fake camera), so the
// other projects keep their own defaults.
test.use({
  permissions: async ({ browserName, permissions }, use) => {
    await use(browserName === 'chromium' ? ['camera'] : permissions);
  },
  launchOptions: [
    async ({ browserName, launchOptions }, use) => {
      await use(
        browserName === 'chromium'
          ? {
              ...launchOptions,
              args: [
                ...(launchOptions.args ?? []),
                '--use-fake-device-for-media-stream',
                '--use-fake-ui-for-media-stream',
                `--use-file-for-fake-video-capture=${VIDEO}`,
              ],
            }
          : launchOptions,
      );
    },
    { scope: 'worker' },
  ],
});

/** A site and an asset with the label's code; returns the asset id. */
async function createAsset(
  request: import('@playwright/test').APIRequestContext,
  baseURL: string,
  code: string,
): Promise<string> {
  const headers = { origin: new URL(baseURL).origin };
  const site = await request.post('/api/v1/sites', {
    headers,
    data: {
      op_id: newId(),
      code: `S${code}`.slice(0, 32),
      name: `Scan plant ${code}`,
      time_zone: 'UTC',
    },
  });
  expect(site.status(), await site.text()).toBe(201);
  const asset = await request.post('/api/v1/assets', {
    headers,
    data: {
      op_id: newId(),
      site_id: ((await site.json()) as { id: string }).id,
      kind: 'equipment',
      code,
      name: `Scanned pump ${code}`,
    },
  });
  expect(asset.status(), await asset.text()).toBe(201);
  return ((await asset.json()) as { id: string }).id;
}

test('the camera reads a ManQI label and opens its asset', async ({
  page,
  browserName,
  baseURL,
}) => {
  test.skip(browserName !== 'chromium', 'Only Chromium has a fake camera.');
  // Each worker films its own label (CODE and VIDEO are made when it loads this file).
  const id = await createAsset(page.request, baseURL ?? '', CODE);
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  const wasm: string[] = [];
  page.on('response', (res) => {
    if (/\.wasm$/.test(new URL(res.url()).pathname)) wasm.push(`${res.status()} ${res.url()}`);
  });
  await page.goto('/scan');
  await expect(page).toHaveURL(`/assets/${id}`, { timeout: 15_000 });
  // Without a native detector the decoder is ManQI's own copy of the WebAssembly file.
  if (!(await page.evaluate(() => 'BarcodeDetector' in window))) {
    expect(wasm).toEqual([
      expect.stringMatching(/^200 http:\/\/localhost:\d+\/assets\/zxing_reader-[\w-]+\.wasm$/),
    ]);
  }
  await expect(page.getByRole('heading', { level: 1, name: new RegExp(CODE) })).toBeVisible();
  expect(errors).toEqual([]);
});

test('camera refused: the page says how to allow it; typing the code opens the asset', async ({
  page,
  baseURL,
}, testInfo) => {
  const code = `TYPE-${testInfo.project.name.slice(0, 3).toUpperCase()}-${Date.now() % 1_000_000}`;
  const id = await createAsset(page.request, baseURL ?? '', code);
  // The user said no to the camera (and the fake camera of this file stays out of the way).
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () =>
      Promise.reject(new DOMException('Permission denied', 'NotAllowedError'));
  });
  await page.goto('/scan');
  await expect(page.getByRole('alert')).toContainText(
    'Allow camera access for this site in the browser settings',
  );
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
  const field = page.getByLabel('Asset code');
  await field.fill('not a code');
  await page.getByRole('button', { name: 'Open' }).click();
  await expect(page.getByText(/Enter the asset code as printed/)).toBeVisible();
  await field.fill(code.toLowerCase());
  await page.getByRole('button', { name: 'Open' }).click();
  await expect(page).toHaveURL(`/assets/${id}`);
});
