import { PDFDict, PDFName, PDFStream } from "pdf-lib";
import { fontInputFromDict } from "../fontCoverage/pdfLibAdapter";
import { proveType3Glyph } from "../fontCoverage/type3Proof";
import type { ContentFontInfo } from "./glyphWidths";
import { runToUnicode } from "./runToUnicode";
import { verticalWritingReason } from "./verticalWriting";

// A Type3 glyph can paint arbitrary page content. Permit removal only when
// its entire advance box is covered and the procedure is a proved stencil
// inside that box. This does not grant permission to encode replacements.
export function type3RemovalInfo(font: PDFDict): ContentFontInfo | null {
  if (font.lookup(PDFName.of("Subtype")) !== PDFName.of("Type3") || verticalWritingReason(font)) return null;
  // The path proof works in glyph coordinates. A stream matrix changes them.
  const procs = font.lookup(PDFName.of("CharProcs"));
  if (!(procs instanceof PDFDict)) return null;
  for (const [, ref] of procs.entries()) {
    const proc = procs.context.lookup(ref);
    if (!(proc instanceof PDFStream) || proc.dict.has(PDFName.of("Matrix"))) return null;
  }
  const input = fontInputFromDict(font);
  const { fontBBox: box, fontMatrix: matrix } = input;
  if (input.error || !input.toUnicode || !matrix || matrix.length !== 6 ||
    matrix.some((n, i) => n !== [0.001, 0, 0, 0.001, 0, 0][i]) ||
    !box || box.length !== 4 || !box.every(Number.isFinite) || box[0]! >= box[2]! || box[1]! >= box[3]!) return null;
  const labels = runToUnicode(input.toUnicode, 1);
  if (!labels) return null;
  const descentEm = Math.min(0, box[1]! / 1000);
  const ascentEm = Math.max(0, box[3]! / 1000);
  type Metrics = { width: number; ascentEm: number; descentEm: number };
  const metrics = new Map<number, Metrics | undefined>();
  const measure = (code: number): Metrics | undefined => {
    if (!labels.has(code)) return;
    const result = proveType3Glyph(input, code);
    if (!result.ok) return;
    const { widthGlyph: width, inkBounds } = result.proof;
    if (!Number.isInteger(width) || width <= 0) return;
    if (!inkBounds) return { width, ascentEm, descentEm };
    const { x, y, w, h } = inkBounds;
    if (x < 0 || x + w > width / 1000 + 1e-9 || y < descentEm - 1e-9 || y + h > ascentEm + 1e-9) return;
    return { width, ascentEm: Math.max(0, y + h), descentEm: Math.min(0, y) };
  };
  const stencilExtent = (code: number) => {
    if (!metrics.has(code)) metrics.set(code, measure(code));
    return metrics.get(code);
  };
  return {
    ok: true, bytesPerCode: 1, appliesWordSpacing: true, ascentEm, descentEm,
    stencilExtent,
    widthOf: code => stencilExtent(code)?.width ?? NaN,
  };
}
