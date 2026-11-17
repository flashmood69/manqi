// What a scanned QR code or a typed code means to the in-app scanner (DECISIONS B-20, B-27,
// B-78). A ManQI label holds `<any host>/a/<CODE>?k=<token>`: the code is taken from any URL
// whose path ends in `/a/<CODE>`, whatever the host, so labels printed with the portal address
// work for staff too. A bare asset code (typed, or a plain-text QR) is accepted as well.
// Anything else is not a ManQI label.

import { codeSchema } from '../../../shared/schemas/common.ts';

/** The asset code (upper-cased), or null when the text is not a ManQI asset label or code. */
export function assetCodeFromScan(text: string): string | null {
  const value = text.trim();
  if (value === '') return null;
  if (/^https?:\/\//i.test(value)) {
    try {
      const match = /\/a\/([^/]+)\/?$/.exec(new URL(value).pathname);
      return match?.[1] ? validCode(decodeURIComponent(match[1])) : null;
    } catch {
      // Not a URL, or a malformed %-escape in it.
      return null;
    }
  }
  return validCode(value);
}

function validCode(value: string): string | null {
  const parsed = codeSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
