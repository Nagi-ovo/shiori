import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { PDFDocument, PDFName } from "pdf-lib";
import { NATIVE_PDFIUM_LIBRARY, openPdfium } from "../../../../scripts/pdf-inplace/nativePdfium";
import { model, overlay } from "../contentText/fixtures.test-support";
import { exportPdf } from "../exportPdf";

const nativeTest = test.skipIf(!existsSync(NATIVE_PDFIUM_LIBRARY));
const face = [0.001, 0, 0, 0.001, 0, 0];
const fillA = "600 0 0 0 600 700 d1 100 0 400 680 re f";

async function replace(first: string, {
  matrix = face, h = 20, shifted = false, w = 12, bounds = [0, -200, 600, 800],
} = {}) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 200]);
  const ctx = doc.context;
  const stream = (ops: string) => ctx.register(ctx.flateStream(ops));
  const font = ctx.register(ctx.obj({
    Type: "Font", Subtype: "Type3", FontMatrix: matrix, FontBBox: bounds,
    CharProcs: { A: shifted ? ctx.register(ctx.flateStream(first, { Matrix: [1, 0, 0, 1, 1200, 0] })) : stream(first), B: stream("600 0 0 0 600 700 d1 50 50 500 300 re f") },
    Encoding: { Type: "Encoding", Differences: [65, "A", "B"] },
    FirstChar: 65, LastChar: 66, Widths: [600, 600], Resources: {},
    ToUnicode: stream("2 beginbfchar <41> <0041> <42> <0042> endbfchar"),
  }));
  page.node.setFontDictionary(PDFName.of("F"), font);
  page.node.set(PDFName.of("Contents"), stream("BT /F 20 Tf 50 100 Td [(A) -200 (B)] TJ ET"));
  const rect = { x: 50, y: 96, w, h };
  const edit = overlay({
    rect, coverRects: [rect], sourceBaselinesPt: [100], fontSize: 20,
    fontFamily: "sans", originalText: "A", text: "I",
  });
  edit.color = "#33506e";
  const source = await doc.save();
  const result = await exportPdf(source, model([edit]), { mode: "flatten" });
  const pdfium = openPdfium(NATIVE_PDFIUM_LIBRARY);
  try {
    const before = pdfium.inspectPage(source);
    const after = pdfium.inspectPage(result.bytes);
    expect(before.text).toContain("A");
    expect(after.text).toContain("I");
    expect(after.glyphs.find(g => g.text === "B")?.origin).toEqual([66, 100]);
    return { excised: result.contentTextOutcomes[0]?.fallback?.excised, text: after.text };
  } finally {
    pdfium.close();
  }
}

nativeTest("restyling a proved Type3 glyph removes only its old label and preserves its neighbor", async () => {
  const { text, excised } = await replace(fillA);
  expect(text).not.toContain("A");
  expect(excised).toBe(true);
});

for (const [reason, proc, matrix] of [
  ["a d0 procedure", "600 0 d0 100 0 400 680 re f"],
  ["unconfirmed painting", "600 0 0 0 600 700 d1 0.5 g 100 0 400 680 re f"],
  ["a false d1 bound", "600 0 0 0 400 700 d1 100 0 400 680 re f"],
  ["conflicting widths", "550 0 0 0 600 700 d1 100 0 400 680 re f"],
  ["ink beyond the declared face bounds", "600 0 0 0 900 700 d1 100 0 750 680 re f"],
  ["a translated matrix", fillA, [0.001, 0, 0, 0.001, 0.3, 0]],
  ["a mirrored matrix", fillA, [0.001, 0, 0, -0.001, 0, 0]],
] as [string, string, number[]?][]) {
  nativeTest(`a Type3 redraw retains original text for ${reason}`, async () => {
    const { text, excised } = await replace(proc, { matrix });
    expect(text).toContain("A");
    expect(excised).toBe(false);
  });
}

nativeTest("a cover that misses the top of Type3 ink must not remove the glyph", async () => {
  const { text, excised } = await replace(fillA, { h: 15 });
  expect(text).toContain("A");
  expect(excised).toBe(false);
});

nativeTest("a transform in a Type3 procedure dictionary can move ink outside the cover", async () => {
  const { text, excised } = await replace(fillA, { shifted: true });
  expect(text).toContain("A");
  expect(excised).toBe(false);
});

nativeTest("a cover of all stencil ink need not include the font's unused ascender", async () => {
  // A reaches 113.6, the font reaches 116, and the cover ends at 114.
  const { text, excised } = await replace(fillA, { h: 18 });
  expect(text).not.toContain("A");
  expect(excised).toBe(true);
});

// Advance 12 pt, ink reaches 14 pt. The adjacent B starts at 16 pt.
const italicBox = [-100, -200, 800, 800];
const italic = "600 0 0 0 700 700 d1 100 0 600 680 re f";

nativeTest("a cover reaching the right edge of a slanted Type3 glyph removes it without shifting B", async () => {
  const { text, excised } = await replace(italic, { w: 14, bounds: italicBox });
  expect(text).not.toContain("A");
  expect(excised).toBe(true);
});

nativeTest("a cover of the advance alone keeps Type3 ink extending beyond it", async () => {
  const { text, excised } = await replace(italic, { w: 13.75, bounds: italicBox });
  expect(text).toContain("A");
  expect(excised).toBe(false);
});

nativeTest("the ink overhanging a left edge is protected as well", async () => {
  const left = "600 0 -90 0 500 700 d1 -80 0 500 680 re f";
  const { text, excised } = await replace(left, { w: 14, bounds: italicBox });
  expect(text).toContain("A");
  expect(excised).toBe(false);
});
