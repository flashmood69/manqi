// The part of pdfmake 0.3 (no bundled types) that ManQI uses: the Node singleton and its fonts.

declare module 'pdfmake' {
  type FontFiles = Record<
    string,
    { normal: string; bold: string; italics: string; bolditalics: string }
  >;
  interface OutputDocument {
    getBuffer(): Promise<Buffer>;
  }
  interface PdfMake {
    addFonts(fonts: FontFiles): void;
    setUrlAccessPolicy(allow: (url: string) => boolean): void;
    setLocalAccessPolicy(allow: (path: string) => boolean): void;
    /** A pdfmake document definition (https://pdfmake.github.io/docs/0.3/). */
    createPdf(definition: Record<string, unknown>): OutputDocument;
  }
  const pdfmake: PdfMake;
  export default pdfmake;
}

declare module 'pdfmake/fonts/Roboto.js' {
  const fonts: Record<
    string,
    { normal: string; bold: string; italics: string; bolditalics: string }
  >;
  export default fonts;
}
