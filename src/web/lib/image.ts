// Photos are resized in the browser before upload (ARCHITECTURE §10, DECISIONS B-49): the
// longest side at most 1600 px, saved as JPEG. Drawing through a canvas also drops the camera's
// EXIF metadata (e.g. GPS position); createImageBitmap applies its rotation first.

export const PHOTO_MAX_PX = 1600;
const JPEG_QUALITY = 0.85;

/** The browser cannot read the image (e.g. HEIC outside Safari, or not an image at all). */
export class PhotoReadError extends Error {
  constructor() {
    super('The image cannot be read.');
    this.name = 'PhotoReadError';
  }
}

/** `width` × `height` scaled down (never up) so the longest side is at most `max`. */
export function fitWithin(
  width: number,
  height: number,
  max: number,
): { width: number; height: number } {
  const longest = Math.max(width, height);
  if (longest <= max) return { width, height };
  const scale = max / longest;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** The photo as a JPEG of at most PHOTO_MAX_PX on its longest side. */
export async function resizePhoto(file: Blob): Promise<Blob> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new PhotoReadError();
  }
  try {
    const size = fitWithin(bitmap.width, bitmap.height, PHOTO_MAX_PX);
    const canvas = document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    const context = canvas.getContext('2d');
    if (!context) throw new PhotoReadError();
    // JPEG has no transparency: transparent areas of a PNG become white, not black.
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, size.width, size.height);
    context.drawImage(bitmap, 0, 0, size.width, size.height);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', JPEG_QUALITY),
    );
    if (!blob) throw new PhotoReadError();
    return blob;
  } finally {
    bitmap.close();
  }
}
