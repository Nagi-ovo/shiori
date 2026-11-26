// Edits the content-stream writers refuse are still drawn: the export
// excises what it can of the covered source glyphs, covers the rest and draws
// the requested text and style on top, as exports did before the writers.
// Failure list: a refused edit (link annotation on the line) vanishing from
// flatten and annotations exports; the fallback not recorded on the outcome;
// an accepted edit changing path.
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
  }

  test("an accepted size change is still installed by the writers", async () => {
    const before = await sourceBytes();
    const edit = overlay({ text: "ABCDE", fontSize: 14, sourceStyle });
    const result = await exportPdf(before, model([edit]), { mode: "flatten" });
    expect(result.contentTextOutcomes?.[0]?.mode).toBe("retypeset");
    expect(result.contentTextOutcomes?.[0]?.fallback).toBeUndefined();
    expect(result.unexcisedEdits).toBe(0);
  });
});
