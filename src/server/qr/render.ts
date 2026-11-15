// QR images and the printable label sheet (PRD AST-04, DECISIONS B-20, B-36).
// Sheet: A4 portrait, 3 × 8 labels of 70 × 37 mm without sheet margins; each label has the QR
// code (at most 30 mm; pdfmake draws whole-point modules, so typically 23–26 mm) and the asset
// code, name, site code and a short caption.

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
/** The space for the QR code; the drawn code is at most this size. */
const QR_SIZE = 30 * MM;
const PADDING = 3 * MM;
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
    const y = TOP + Math.floor(position / COLUMNS) * LABEL.height;
    content.push({
      absolutePosition: { x: x + PADDING / 2, y: y + (LABEL.height - QR_SIZE) / 2 },
      qr: label.url,
      fit: QR_SIZE,
      eccLevel: 'M',
    });
    content.push({
      absolutePosition: { x: x + PADDING + QR_SIZE, y: y + PADDING },
      columns: [
        {
          width: LABEL.width - QR_SIZE - PADDING * 2,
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
