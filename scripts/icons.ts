// Draws the PWA icons from the logo master (src/web/assets/brand/manqi.svg) into public/icons/
// (DECISIONS B-69 option b). Run `npm run icons` once after the logo changes and commit the
// PNGs; building the app never needs a browser. Uses Playwright's Chromium (a dev dependency)
// to rasterize the SVG, so no image library is added. The logo is black on transparent, so
// every icon gets a white background (iOS shows transparency as black).

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from '@playwright/test';

const root = path.resolve(import.meta.dirname, '..');
const master = path.join(root, 'src/web/assets/brand/manqi.svg');
const outDir = path.join(root, 'public/icons');

/** `logo` = share of the side the logo fills; maskable icons keep it in the 80 % safe zone. */
const ICONS = [
  { file: 'icon-192.png', size: 192, logo: 0.84 },
  { file: 'icon-512.png', size: 512, logo: 0.84 },
  { file: 'icon-maskable-512.png', size: 512, logo: 0.6 },
  { file: 'apple-touch-icon.png', size: 180, logo: 0.84 },
] as const;

const svg = (await readFile(master)).toString('base64');
await mkdir(outDir, { recursive: true });
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  for (const icon of ICONS) {
    const logo = Math.round(icon.size * icon.logo);
    await page.setViewportSize({ width: icon.size, height: icon.size });
    await page.setContent(
      `<html><body style="margin:0;width:${icon.size}px;height:${icon.size}px;background:#fff;display:flex;align-items:center;justify-content:center">` +
        `<img src="data:image/svg+xml;base64,${svg}" width="${logo}" height="${logo}"></body></html>`,
    );
    await page.locator('img').evaluate((img: HTMLImageElement) => img.decode());
    const png = await page.screenshot({ omitBackground: false });
    await writeFile(path.join(outDir, icon.file), png);
    process.stdout.write(`public/icons/${icon.file} (${icon.size}×${icon.size})\n`);
  }
} finally {
  await browser.close();
}
