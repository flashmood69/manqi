// Uploaded files (ARCHITECTURE §9, DECISIONS B-47): the allow-list, the size limit and the
// magic-byte check. Pure and shared, so the browser can check a file before it queues it.

/** The file types ManQI accepts, matching the `files_mime_type_check` constraint. */
export const FILE_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
] as const;
export type FileMimeType = (typeof FILE_MIME_TYPES)[number];

/** 10 MB, matching the `files_size_bytes_check` constraint. */
export const FILE_MAX_BYTES = 10 * 1024 * 1024;

/** File name extension per type, for download names. */
export const FILE_EXTENSIONS: Record<FileMimeType, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
};

function startsWith(bytes: Uint8Array, signature: readonly number[], offset = 0): boolean {
  if (bytes.length < offset + signature.length) return false;
  return signature.every((byte, i) => bytes[offset + i] === byte);
}

const JPEG = [0xff, 0xd8, 0xff];
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** `RIFF`, then 4 bytes of length, then `WEBP`. */
const RIFF = [0x52, 0x49, 0x46, 0x46];
const WEBP = [0x57, 0x45, 0x42, 0x50];
/** `%PDF-` */
const PDF = [0x25, 0x50, 0x44, 0x46, 0x2d];

/** The type of `bytes` by their magic bytes, or null when it is not an allowed type. */
export function detectFileType(bytes: Uint8Array): FileMimeType | null {
  if (startsWith(bytes, JPEG)) return 'image/jpeg';
  if (startsWith(bytes, PNG)) return 'image/png';
  if (startsWith(bytes, RIFF) && startsWith(bytes, WEBP, 8)) return 'image/webp';
  if (startsWith(bytes, PDF)) return 'application/pdf';
  return null;
}

/** Whether `value` (e.g. a Content-Type without parameters) is an allowed type. */
export function isFileMimeType(value: string): value is FileMimeType {
  return (FILE_MIME_TYPES as readonly string[]).includes(value);
}
