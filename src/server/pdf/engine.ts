// pdfmake, set up once for every PDF ManQI makes (QR label sheets, B-36; reports, B-16, B-75):
// the bundled Roboto fonts are the only files it may read, and it never fetches URLs. Images are
// passed in as data URLs by the caller.

import path from 'node:path';
import pdfmake from 'pdfmake';
import roboto from 'pdfmake/fonts/Roboto.js';

const FONT_DIR = path.dirname(roboto.Roboto?.normal ?? '');
pdfmake.addFonts(roboto);
pdfmake.setLocalAccessPolicy((file) => path.dirname(file) === FONT_DIR);
pdfmake.setUrlAccessPolicy(() => false);

/** Renders a pdfmake document definition (https://pdfmake.github.io/docs/0.3/). */
export function renderPdf(definition: Record<string, unknown>): Promise<Buffer> {
  return pdfmake.createPdf(definition).getBuffer();
}
