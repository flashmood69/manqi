// The QR detector of the in-app scanner (DECISIONS B-78): the browser's own `BarcodeDetector`
// when it reads QR codes (Chrome on Android, Safari on macOS), else the `barcode-detector`
// ponyfill (iPhone, iPad, desktop Chrome on Windows and Linux, Firefox). The ponyfill decodes
// with ZXing compiled to WebAssembly; its .wasm file is served by ManQI from /assets/ (never
// the library's default CDN), so scanning works offline and on closed networks. It is loaded
// only when needed, so browsers with a native detector never download it.

export type QrDetector = {
  detect: (source: HTMLVideoElement) => Promise<readonly { rawValue: string }[]>;
};

type NativeDetectorClass = {
  new (options: { formats: string[] }): QrDetector;
  getSupportedFormats: () => Promise<string[]>;
};

async function nativeDetector(): Promise<QrDetector | null> {
  const Native = (globalThis as { BarcodeDetector?: NativeDetectorClass }).BarcodeDetector;
  if (!Native) return null;
  try {
    const formats = await Native.getSupportedFormats();
    return formats.includes('qr_code') ? new Native({ formats: ['qr_code'] }) : null;
  } catch {
    return null;
  }
}

export async function createQrDetector(): Promise<QrDetector> {
  const native = await nativeDetector();
  if (native) return native;
  const [{ BarcodeDetector, prepareZXingModule }, { default: wasmUrl }] = await Promise.all([
    import('barcode-detector/ponyfill'),
    import('zxing-wasm/reader/zxing_reader.wasm?url'),
  ]);
  prepareZXingModule({
    overrides: {
      locateFile: (path: string, prefix: string) =>
        path.endsWith('.wasm') ? wasmUrl : prefix + path,
    },
  });
  return new BarcodeDetector({ formats: ['qr_code'] });
}
