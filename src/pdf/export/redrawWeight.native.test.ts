import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { NATIVE_PDFIUM_LIBRARY, openPdfium } from "../../../scripts/pdf-inplace/nativePdfium";
import { fixture, model, overlay } from "./contentText/fixtures.test-support";
import { exportPdf, type ExportMode } from "./exportPdf";

const nativeTest = test.skipIf(!existsSync(NATIVE_PDFIUM_LIBRARY));
const bundled = (name: string) => readFile(`src/assets/fonts/${name}`);

// Recolor two copies of the same text. Toggle Bold only on the second
// so that weight leaking between overlays also fails the comparison.
async function compareWeights(text: string, mode: ExportMode, loadFont = bundled) {
  const { doc } = await fixture("BT /F1 24 Tf 50 140 Td (A) Tj 0 -80 Td (A) Tj ET");
  const edits = [140, 60].map((y, i) => {
    const rect = { x: 50, y: y - 6, w: 240, h: 28 };
    const edit = overlay({
      id: "line" + i, rect, coverRects: [{ ...rect, w: 14.4 }], fontSize: 24,
      fontFamily: "sans", sourceBaselinesPt: [y], originalText: "A", text,
    });
    edit.color = "#33506e";
    edit.bold = i === 1;
    return edit;
  });
  const result = await exportPdf(await doc.save(), model(edits), {
    mode, inPlaceFallback: { loadFont },
    unicodeFontBytes: await bundled("NotoSansSC-Regular.otf"),
    unicodeJpFontBytes: await bundled("NotoSansJP-Regular.otf"),
  });
  const pdfium = openPdfium(NATIVE_PDFIUM_LIBRARY);
  try {
    const { text, pixels, glyphs } = pdfium.inspectPage(result.bytes, 0, true);
    // Integrate red-channel coverage including antialiased edges in BGRA.
    let regular = 0, bold = 0;
    for (let i = 2; i < pixels!.length; i += 4) {
      if (i < pixels!.length / 2) regular += 255 - pixels![i]!;
      else bold += 255 - pixels![i]!;
    }
    const lines = [140, 60].map(y => glyphs.filter(g => Math.abs(g.origin[1] - y) < 0.01)
      .map(g => g.text).join(""));
    return { regular, bold, lines, text, lost: result.lostChars };
  } finally {
    pdfium.close();
  }
}

for (const [text, mode] of [
  ["河", "annotations"], ["かな需要调整", "flatten"],
  ["한글 읽다", "annotations"], ["漢한ｶ调", "flatten"],
] as const) {
  nativeTest(`a fallback redraw keeps the glyphs and the requested weight of ${text} (${mode})`, async () => {
    const result = await compareWeights(text, mode);
    expect(result.lost).toBe(0);
    expect(result.lines).toEqual([text, text]);
    expect(result.regular).toBeGreaterThan(0);
    expect(result.bold).toBeGreaterThan(result.regular * 1.15);
  });
}

nativeTest("an unavailable bold face preserves readable glyphs using the regular face", async () => {
  const result = await compareWeights("河", "flatten", async () => { throw Error("offline"); });
  expect(result.lost).toBe(0);
  expect(result.lines).toEqual(["河", "河"]);
  expect(result.regular).toBeGreaterThan(0);
  expect(result.bold).toBeCloseTo(result.regular, -1);
});

nativeTest("an unavailable Korean font cannot turn missing Hangul into searchable labels", async () => {
  const result = await compareWeights("한", "annotations", async () => { throw Error("offline"); });
  expect(result.lost).toBe(2);
  expect(result.text).not.toContain("한");
});

nativeTest("one unavailable character does not discard adjacent Hangul", async () => {
  const result = await compareWeights("한𡃁", "flatten");
  expect(result.lost).toBe(2);
  expect(result.text).not.toContain("𡃁");
  expect(result.bold).toBeGreaterThan(result.regular * 1.15);
});
