import type { bindPdfium } from "./generated/shiori_core_wasm.js";

/** Numeric exports from the same Emscripten instance as pdfium-render. */
export type PdfiumFontApi = {
  HEAPU8: Uint8Array;
  HEAPU32: Uint32Array;
  HEAPF32: Float32Array;
  _FPDFText_IsHyphen(text: number, index: number): number;
  _FPDFText_GetFontSize(text: number, index: number): number;
  _FPDFTextObj_GetFont(object: number): number;
  _FPDFText_GetCharOrigin(text: number, index: number, x: number, y: number): number;
  _FPDFText_GetLooseCharBox(text: number, index: number, rect: number): number;
  _FPDFText_GetMatrix(text: number, index: number, matrix: number): number;
  _malloc(size: number): number;
  _free(ptr: number): void;
  _FPDFTextObj_GetFontSize(object: number, size: number): number;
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

// The largest output is an FS_MATRIX, six single-precision components.
const SCRATCH_BYTES = 6 * Float32Array.BYTES_PER_ELEMENT;

/**
 * The core checks every one- and two-byte code in each embedded font.
 * Use typed calls for the repeated operations and borrow the core's arrays
 * only until the call returns. No document or font handle is retained.
 */
export function createFontHost(pdfium: PdfiumFontApi): Parameters<typeof bindPdfium>[0] {
  // Synchronous calls on a single worker share one output buffer for the
  // lifetime of its PDFium module.
  const scratch = pdfium._malloc(SCRATCH_BYTES);
  if (!scratch) throw new Error("PDFium could not allocate font scratch space");
  const word = scratch / Float32Array.BYTES_PER_ELEMENT;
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
        // Place the empty row so PDFium only measures the characters once.
        pdfium._FPDFPageObj_Transform(object, 1, 0, 0, 1, 0, y);
        if (!pdfium._FPDFText_SetCharcodes(object, ptr, codes.length)) {
          pdfium._FPDFPageObj_Destroy(object);
          return 0;
        }
        // InsertObject takes ownership even on failure (fpdf_edit.h).
        return pdfium._FPDFPage_InsertObject(page, object) ? object : 0;
      } finally {
        if (ptr !== scratch) pdfium._free(ptr);
      }
    },
    // A map error can put the original code in the Unicode field.
    // Only fetch it when the core is checking a whole row for gaps.
    probeUnits(text, first, includeMapErrors, out) {
      for (let i = 0; i < out.length; i += 3) {
        const index = first + i / 3;
        const error = pdfium._FPDFText_HasUnicodeMapError(text, index);
        if ((!includeMapErrors && error === 1) || pdfium._FPDFText_IsGenerated(text, index) === 1) {
          out[i] = 0;
          continue;
        }
        out[i] = pdfium._FPDFText_GetTextObject(text, index);
        out[i + 1] = pdfium._FPDFText_GetUnicode(text, index);
        out[i + 2] = error;
      }
    },

    // CharOrigin uses two doubles. FS_RECTF and FS_MATRIX are contiguous
    // floats. Leave the core's defaults intact for a missing measurement.
    measureCharacter(text, index, origin, box, matrix, info) {
      if (pdfium._FPDFText_GetCharOrigin(text, index, scratch, scratch + 8)) {
        const point = scratchView();
        origin[0] = point.getFloat64(0, true);
        origin[1] = point.getFloat64(8, true);
      }
      if (pdfium._FPDFText_GetLooseCharBox(text, index, scratch)) {
        box.set(pdfium.HEAPF32.subarray(word, word + box.length));
      }
      if (pdfium._FPDFText_GetMatrix(text, index, scratch)) {
        matrix.set(pdfium.HEAPF32.subarray(word, word + matrix.length));
      }
      // Keep PDFium's raw flags. The core decides how to handle unmapped
      // codes, hyphens and generated whitespace on both platforms.
      const object = pdfium._FPDFText_GetTextObject(text, index);
      info[0] = pdfium._FPDFText_GetUnicode(text, index);
      info[1] = pdfium._FPDFText_IsHyphen(text, index);
      info[2] = pdfium._FPDFText_HasUnicodeMapError(text, index);
      info[3] = pdfium._FPDFText_IsGenerated(text, index);
      info[4] = object;
      info[5] = object ? pdfium._FPDFTextObj_GetFont(object) : 0;
      return pdfium._FPDFText_GetFontSize(text, index);
    },

    characterWidth(object, font, unicode, out) {
      if (!pdfium._FPDFTextObj_GetFontSize(object, scratch)) return false;
      const size = scratchView().getFloat32(0, true);
      if (!pdfium._FPDFFont_GetGlyphWidth(font, unicode, size, scratch)) return false;
      out[0] = scratchView().getFloat32(0, true);
      return true;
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
        out[i + 1] = point.getFloat32(0, true);
        out[i + 2] = point.getFloat32(4, true);
        out[i] = pdfium._FPDFPathSegment_GetType(segment);
        out[i + 3] = pdfium._FPDFPathSegment_GetClose(segment);
      }
    },
  };
}
