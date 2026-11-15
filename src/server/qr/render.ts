// QR images and the printable label sheet (PRD AST-04, DECISIONS B-20, B-36).
// Sheet: A4 portrait, 3 × 8 labels of 70 × 37 mm without sheet margins. Each label has a 24 mm
// QR code and the asset code, name, site code and a short caption. Everything stays at least
// 4 mm inside the label, so nothing falls into a printer's unprintable border at the sheet edge.

import path from 'node:path';
import pdfmake from 'pdfmake';
import roboto from 'pdfmake/fonts/Roboto.js';
import QRCode from 'qrcode';
import { LABELS_PER_SHEET } from '../../shared/schemas/assets.ts';

/** PDF points per millimetre. */
const MM = 72 / 25.4;
const COLUMNS = 3;
const LABEL = { width: 70 * MM, height: 37 * MM };
/** 8 × 37 mm = 296 mm: the spare millimetre of A4 is split above and below. */
const TOP = 0.5 * MM;
/** The drawn QR code, exactly (the white label around it is its quiet zone). */
const QR_SIZE = 24 * MM;
/** From the label's left edge to the QR code. */
const QR_LEFT = 5 * MM;
/** From the QR code to the text, and from the text to the label's right edge. */
const GAP = 3 * MM;
const RIGHT = 4 * MM;
const TEXT_LEFT = QR_LEFT + QR_SIZE + GAP;
const TEXT_WIDTH = LABEL.width - TEXT_LEFT - RIGHT;
/** QR code and text start at the same height; the QR code is centred in the label. */
const CONTENT_TOP = (LABEL.height - QR_SIZE) / 2;
const NAME_MAX = 60;

const FONT_DIR = path.dirname(roboto.Roboto?.normal ?? '');
pdfmake.addFonts(roboto);
// Fonts are the only files a label sheet reads; nothing is fetched from URLs.
pdfmake.setLocalAccessPolicy((file) => path.dirname(file) === FONT_DIR);
pdfmake.setUrlAccessPolicy(() => false);

export type LabelData = { url: string; code: string; name: string; siteCode: string };

/** The QR code of `url` as an SVG document (error correction M, quiet zone of 2 modules). */
export function qrSvg(url: string): Promise<string> {
  return QRCode.toString(url, { type: 'svg', errorCorrectionLevel: 'M', margin: 2 });
}

/**
 * The QR code of `url` as pdfmake canvas rectangles of exactly `size` points, from the same
 * encoder as the SVG. Dark modules next to each other in a row are drawn as one rectangle.
 */
function qrCanvas(url: string, size: number) {
  const { modules } = QRCode.create(url, { errorCorrectionLevel: 'M' });
  const n = modules.size;
  const unit = size / n;
  const rects: Record<string, unknown>[] = [];
  for (let row = 0; row < n; row++) {
    let col = 0;
    while (col < n) {
      if (!modules.data[row * n + col]) {
        col++;
        continue;
      }
      const from = col;
      while (col < n && modules.data[row * n + col]) col++;
      rects.push({
        type: 'rect',
        x: from * unit,
        y: row * unit,
        w: (col - from) * unit,
        h: unit,
        color: '#000000',
      });
    }
  }
  return rects;
}

function shorten(text: string): string {
  return text.length > NAME_MAX ? `${text.slice(0, NAME_MAX - 1)}…` : text;
}

/**
 * The label sheet as a PDF. `start` (1–24) is the first free position on the first sheet, so a
 * partly used sheet can be finished; positions run left to right, top to bottom.
 */
export async function labelSheetPdf(
  labels: LabelData[],
  start: number,
  meta: { title: string; caption: string },
): Promise<Buffer> {
  const content: Record<string, unknown>[] = [];
  labels.forEach((label, i) => {
    const slot = start - 1 + i;
    const position = slot % LABELS_PER_SHEET;
    if (position === 0 && slot > 0) content.push({ text: '', pageBreak: 'before' });
    const x = (position % COLUMNS) * LABEL.width;
    const y = TOP + Math.floor(position / COLUMNS) * LABEL.height + CONTENT_TOP;
    content.push({
      absolutePosition: { x: x + QR_LEFT, y },
      canvas: qrCanvas(label.url, QR_SIZE),
    });
    content.push({
      absolutePosition: { x: x + TEXT_LEFT, y },
      columns: [
        {
          width: TEXT_WIDTH,
          stack: [
            { text: label.code, bold: true, fontSize: 11 },
            { text: shorten(label.name), fontSize: 8, margin: [0, 2, 0, 0] },
            { text: label.siteCode, fontSize: 7, color: '#444444', margin: [0, 2, 0, 0] },
            { text: meta.caption, fontSize: 6.5, color: '#444444', margin: [0, 3, 0, 0] },
          ],
        },
      ],
    });
  });

  return pdfmake
    .createPdf({
      pageSize: 'A4',
      pageOrientation: 'portrait',
      pageMargins: [0, 0, 0, 0],
      info: { title: meta.title, creator: 'ManQI', producer: 'ManQI' },
      defaultStyle: { font: 'Roboto' },
      content,
    })
    .getBuffer();
}
