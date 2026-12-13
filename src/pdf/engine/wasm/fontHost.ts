import type { bindPdfium } from "./generated/shiori_core_wasm.js";

/** Numeric exports from the same Emscripten instance as pdfium-render. */
export type PdfiumFontApi = {
  HEAPU8: Uint8Array;
  HEAPU32: Uint32Array;
  _malloc(size: number): number;
  _free(ptr: number): void;
  _FPDFFont_GetGlyphWidth(font: number, unicode: number, size: number, width: number): number;
  _FPDFFont_GetGlyphPath(font: number, unicode: number, size: number): number;
  _FPDFGlyphPath_CountGlyphSegments(glyph: number): number;
  _FPDFPageObj_CreateTextObj(document: number, font: number, size: number): number;
  _FPDFText_SetCharcodes(object: number, codes: number, count: number): number;
  _FPDFPageObj_Transform(
    object: number, a: number, b: number, c: number, d: number, e: number, f: number,
  ): void;
  _FPDFPage_InsertObject(page: number, object: number): number;
  _FPDFPageObj_Destroy(object: number): void;
  _FPDFText_HasUnicodeMapError(text: number, index: number): number;
  _FPDFText_GetTextObject(text: number, index: number): number;
  _FPDFText_IsGenerated(text: number, index: number): number;
  _FPDFText_GetUnicode(text: number, index: number): number;
  _FPDFGlyphPath_GetGlyphPathSegment(glyph: number, index: number): number;
  _FPDFPathSegment_GetPoint(segment: number, x: number, y: number): number;
  _FPDFPathSegment_GetType(segment: number): number;
  _FPDFPathSegment_GetClose(segment: number): number;
  _FPDFFont_GetFontData(font: number, buffer: number, length: number, outLength: number): number;
  _FPDFText_LoadFont(doc: number, buffer: number, size: number, fontType: number, cid: number): number;
};

const SCRATCH_BYTES = 8;

/**
 * The core checks every one- and two-byte code in each embedded font.
 * Use typed calls for the repeated operations and borrow the core's arrays
 * only until the call returns. No document or font handle is retained.
 */
export function createFontHost(pdfium: PdfiumFontApi): Parameters<typeof bindPdfium>[0] {
  // Calls are synchronous on a single worker. Two words suffice for all
  // out-pointers and live as long as the worker's PDFium module.
  const scratch = pdfium._malloc(SCRATCH_BYTES);
  if (!scratch) throw new Error("PDFium could not allocate font scratch space");
  let view = new DataView(pdfium.HEAPU8.buffer, scratch, SCRATCH_BYTES);
  function scratchView(): DataView {
    // Loading a large font can grow PDFium's heap and detach the old view.
    const { buffer } = pdfium.HEAPU8;
    if (view.buffer !== buffer) view = new DataView(buffer, scratch, SCRATCH_BYTES);
    return view;
  }

  return {
    // For a size query pdfium-render 0.9.4 would copy the entire font
    // to address zero in the core. Only the length should cross heaps.
    fontDataSize(font) {
      return pdfium._FPDFFont_GetFontData(font, 0, 0, scratch)
        ? scratchView().getUint32(0, true)
        : 0;
    },
    // pdfium-render's LoadFont takes a view of the core's bytes before
    // allocating a second copy there. Growing that heap detaches the view.
    // Allocate only in PDFium, which copies the data into the loaded font.
    loadFont(doc, program, fontType, cid) {
      const ptr = pdfium._malloc(program.byteLength);
      if (!ptr) return 0;
      try {
        pdfium.HEAPU8.set(program, ptr);
        return pdfium._FPDFText_LoadFont(doc, ptr, program.byteLength, fontType, cid);
      } finally {
        pdfium._free(ptr);
      }
    },

    insertCodes(document, page, font, size, y, codes) {
      // Most rows in the right-to-left pass contain a single code.
      const ptr = codes.byteLength <= SCRATCH_BYTES ? scratch : pdfium._malloc(codes.byteLength);
      if (!ptr) return 0;
      try {
        pdfium.HEAPU32.set(codes, ptr / 4);
        const object = pdfium._FPDFPageObj_CreateTextObj(document, font, size);
        if (!object) return 0;
        if (!pdfium._FPDFText_SetCharcodes(object, ptr, codes.length)) {
          pdfium._FPDFPageObj_Destroy(object);
          return 0;
        }
        pdfium._FPDFPageObj_Transform(object, 1, 0, 0, 1, 0, y);
        // InsertObject takes ownership even on failure (fpdf_edit.h).
        return pdfium._FPDFPage_InsertObject(page, object) ? object : 0;
      } finally {
        if (ptr !== scratch) pdfium._free(ptr);
      }
    },
    textObject: pdfium._FPDFText_GetTextObject,
    mappedUnicode(text, index) {
      if (
        pdfium._FPDFText_HasUnicodeMapError(text, index) === 1 ||
        pdfium._FPDFText_IsGenerated(text, index) === 1
      ) return 0;
      return pdfium._FPDFText_GetUnicode(text, index);
    },

    glyphInfo(font, unicode, size, out) {
      out[0] = pdfium._FPDFFont_GetGlyphWidth(font, unicode, size, scratch)
        ? scratchView().getFloat32(0, true)
        : 0;
      const glyph = pdfium._FPDFFont_GetGlyphPath(font, unicode, size);
      out[1] = glyph ? pdfium._FPDFGlyphPath_CountGlyphSegments(glyph) : -1;
      return glyph;
    },

    // Read a batch into the core's scratch space, reusing one pair of
    // PDFium out-pointers. Rounding and hashing stay in the shared core.
    glyphSegments(glyph, first, out) {
      for (let i = 0; i < out.length; i += 4) {
        const segment = pdfium._FPDFGlyphPath_GetGlyphPathSegment(glyph, first + i / 4);
        if (!segment || !pdfium._FPDFPathSegment_GetPoint(segment, scratch, scratch + 4)) {
          // The type itself may be -1, so reserve NaN for a missing point.
          out[i] = NaN;
          continue;
        }
        const point = scratchView();
        out[i] = pdfium._FPDFPathSegment_GetType(segment);
        out[i + 1] = point.getFloat32(0, true);
        out[i + 2] = point.getFloat32(4, true);
        out[i + 3] = pdfium._FPDFPathSegment_GetClose(segment);
      }
    },
  };
}
