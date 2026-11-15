// Random temporary passwords (DECISIONS B-21), made in the browser and by user imports:
// 16 characters from an alphabet without look-alikes (0/O, 1/l/I), so they can be read out or
// written down. Uses Web Crypto, available in browsers and in Node.

const ALPHABET = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function generatePassword(
  length = 16,
  random: (bytes: Uint8Array<ArrayBuffer>) => void = (bytes) => crypto.getRandomValues(bytes),
): string {
  // Rejection sampling: bytes ≥ the largest multiple of the alphabet size are skipped, so every
  // character is equally likely.
  const limit = 256 - (256 % ALPHABET.length);
  let out = '';
  const bytes = new Uint8Array(length * 2);
  while (out.length < length) {
    random(bytes);
    for (const byte of bytes) {
      if (byte < limit && out.length < length) out += ALPHABET[byte % ALPHABET.length];
    }
  }
  return out;
}
