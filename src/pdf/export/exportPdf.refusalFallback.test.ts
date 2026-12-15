// Edits the content-stream writers refuse are still drawn: the export
// excises what it can of the covered source glyphs, covers the rest and draws
// the requested text and style on top, as exports did before the writers.
// Failure list: a refused edit (link annotation on the line) vanishing from
// flatten and annotations exports; a colour-only or bold-only change reported
// as installed while the page keeps the source style; a legacy draft without a
// captured source style losing its requested size; the fallback not recorded
// on the outcome; an accepted edit changing path.
import { describe, expect, test } from "bun:test";
import { PDFName } from "pdf-lib";
import { exportPdf } from "./exportPdf";
import { fixture, model, overlay } from "./contentText/fixtures.test-support";
import { NATIVE_PDFIUM_LIBRARY, openPdfium } from "../../../scripts/pdf-inplace/nativePdfium";
import type { ContentTextOverlay } from "../model/types";

const SOURCE = "BT /F1 10 Tf 50 100 Td (ABCDE) Tj ET";
const sourceStyle: NonNullable<ContentTextOverlay["sourceStyle"]> = {
  fontSize: 10, color: "#000000", bold: false, align: "left", fontFamily: "mono", backgroundColor: "#ffffff",
};
const modes = ["flatten", "annotations"] as const;

async function sourceBytes(link = false) {
  const f = await fixture(SOURCE);
  if (link) {
    f.page.node.set(PDFName.of("Annots"), f.doc.context.obj([
      { Type: "Annot", Subtype: "Link", Rect: [48, 96, 85, 112], Border: [0, 0, 0] },
    ]));
  }
  return f.doc.save();
}

function rendered(bytes: Uint8Array) {
  const native = openPdfium(NATIVE_PDFIUM_LIBRARY);
  try { return native.inspectPage(bytes, 0, true); } finally { native.close(); }
}

/** Sum pixel coverage (2x render, BGRA) inside a PDF-space box. */
function coverage(page: ReturnType<typeof rendered>, box: { x: number; y: number; w: number; h: number },
  weight: (b: number, g: number, r: number) => number) {
  const w = Math.round(page.width * 2), pixels = page.pixels!;
  let count = 0;
  for (let y = Math.floor((page.height - box.y - box.h) * 2); y < Math.ceil((page.height - box.y) * 2); y++) {
    for (let x = Math.floor(box.x * 2); x < Math.ceil((box.x + box.w) * 2); x++) {
      const o = (y * w + x) * 4;
      count += weight(pixels[o]!, pixels[o + 1]!, pixels[o + 2]!);
    }
  }
  return count;
}
const TEXT_BOX = { x: 45, y: 92, w: 60, h: 22 };
// Black on white. Count antialiased edges proportionally so a one-level
// change in a grey pixel cannot add or remove a whole pixel of ink.
const ink = (b: number, g: number, r: number) => 1 - (b + g + r) / (3 * 255);
const red = (b: number, g: number, r: number) => Number(r > 180 && g < 90 && b < 90);

describe("refused content-text edits fall back to drawing over the source", () => {
  for (const mode of modes) {
    test(`a link on the line refuses the rewrite but the edit is drawn (${mode})`, async () => {
      const before = await sourceBytes(true);
      const edit = overlay({ text: "ABCDE FGHIJ KLMNO" });
      const result = await exportPdf(before, model([edit]), { mode });
      expect(result.contentTextOutcomes?.[0]).toMatchObject({ mode: "unsupported", reason: "annotation-anchor" });
      expect(result.contentTextOutcomes?.[0]?.fallback).toBeDefined();
      const page = rendered(result.bytes);
      expect(page.text.replace(/\s/gu, "")).toBe("ABCDEFGHIJKLMNO");
      expect(result.unexcisedEdits).toBe(1);
    });

    test(`a colour-only change is drawn in the requested colour (${mode})`, async () => {
      const before = await sourceBytes();
      const edit = overlay({ text: "ABCDE", color: "#ff0000", sourceStyle });
      const result = await exportPdf(before, model([edit]), { mode });
      expect(result.contentTextOutcomes?.[0]).toMatchObject({ mode: "unsupported", reason: "style-change" });
      expect(coverage(rendered(before), TEXT_BOX, red)).toBe(0);
      const page = rendered(result.bytes);
      expect(coverage(page, TEXT_BOX, red)).toBeGreaterThan(20);
      expect(page.text.trim()).toBe("ABCDE");
    });

    test(`turning bold on is drawn heavier than the source (${mode})`, async () => {
      const before = await sourceBytes();
      const edit = overlay({ text: "ABCDE", bold: true, sourceStyle });
      const result = await exportPdf(before, model([edit]), { mode });
      expect(result.contentTextOutcomes?.[0]).toMatchObject({ mode: "unsupported", reason: "style-change" });
      const page = rendered(result.bytes);
      expect(page.text.trim()).toBe("ABCDE");
      expect(coverage(page, TEXT_BOX, ink)).toBeGreaterThan(coverage(rendered(before), TEXT_BOX, ink) * 1.15);
    });
  }

  test("a draft without a captured source style keeps its requested size", async () => {
    const before = await sourceBytes();
    const edit = overlay({ text: "ABCDE", fontSize: 14 });
    delete edit.sourceStyle;
    const result = await exportPdf(before, model([edit]), { mode: "flatten" });
    expect(result.contentTextOutcomes?.[0]).toMatchObject({ mode: "unsupported", reason: "missing-source-style" });
    const glyphs = rendered(result.bytes).glyphs.filter(g => g.text.trim());
    expect(glyphs.map(g => g.text).join("")).toBe("ABCDE");
    for (const glyph of glyphs) expect(glyph.fontSize).toBeCloseTo(14, 0);
  });

  test("an accepted size change is still installed by the writers", async () => {
    const before = await sourceBytes();
    const edit = overlay({ text: "ABCDE", fontSize: 14, sourceStyle });
    const result = await exportPdf(before, model([edit]), { mode: "flatten" });
    expect(result.contentTextOutcomes?.[0]?.mode).toBe("retypeset");
    expect(result.contentTextOutcomes?.[0]?.fallback).toBeUndefined();
    expect(result.unexcisedEdits).toBe(0);
  });
});
