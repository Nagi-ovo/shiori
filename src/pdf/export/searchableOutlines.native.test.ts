import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { NATIVE_PDFIUM_LIBRARY, openPdfium } from "../../../scripts/pdf-inplace/nativePdfium";
import { fixture, model, overlay } from "./contentText/fixtures.test-support";
import { exportPdf, type ExportMode } from "./exportPdf";

const nativeTest = test.skipIf(!existsSync(NATIVE_PDFIUM_LIBRARY));

async function redraw(text: string, mode: ExportMode, previous?: Uint8Array, size = 24, italic = false) {
  const source = previous ?? await (await fixture("BT /F1 24 Tf 50 100 Td (A) Tj ET")).doc.save();
  const rect = { x: 50, y: 94, w: 240, h: 28 };
  const edit = overlay({
    rect, coverRects: [{ ...rect, w: previous ? 24 : 14.4 }], fontSize: 24,
    fontFamily: "sans", sourceBaselinesPt: [100], originalText: previous ? "河" : "A", text,
  });
  edit.fontSize = size;
  edit.italic = italic;
  edit.color = previous ? "#285a9c" : "#33506e";
  const result = await exportPdf(source, model([edit]), {
    mode,
    unicodeFontBytes: await readFile("src/assets/fonts/NotoSansSC-Regular.otf"),
    unicodeJpFontBytes: await readFile("src/assets/fonts/NotoSansJP-Regular.otf"),
  });
  const pdfium = openPdfium(NATIVE_PDFIUM_LIBRARY);
  try {
    const { text, glyphs, pixels } = pdfium.inspectPage(result.bytes, 0, true);
    let blue = 0;
    for (let i = 0; i < pixels!.length; i += 4) {
      // The native evidence bitmap is BGRA.
      if (pixels![i]! > pixels![i + 2]! + 20) blue++;
    }
    return {
      text, blue, glyphs, bytes: result.bytes, lost: result.lostChars,
      excised: result.contentTextOutcomes[0]?.fallback?.excised,
    };
  } finally {
    pdfium.close();
  }
}

for (const mode of ["annotations", "flatten"] as const) {
  nativeTest(`a recolored CJK edit stays searchable with the right advances (${mode})`, async () => {
    const result = await redraw("大河 河 Hi栞", mode);
    expect(result.excised).toBe(true);
    expect(result.lost).toBe(0);
    expect(result.blue).toBeGreaterThan(600);
    expect(result.text).toBe("大河 河 Hi栞");
    expect(result.glyphs[0]!.origin).toEqual([50, 100]);
    expect(result.glyphs[1]!.origin).toEqual([74, 100]);
  });
}

nativeTest("a saved CJK redraw can be recolored again without leaving the old word in Find", async () => {
  const first = await redraw("河", "flatten");
  const again = await redraw("山", "flatten", first.bytes);
  expect(again.text).toBe("山");
  expect(again.lost).toBe(0);
  expect(again.excised).toBe(true);
  expect(again.blue).toBeGreaterThan(100);
});

nativeTest("a supplementary character from the other Noto face keeps its whole label", async () => {
  const result = await redraw("简𠮷", "annotations");
  expect(result.lost).toBe(0);
  expect(result.text).toBe("简𠮷");
  expect(result.glyphs[1]!.origin).toEqual([74, 100]);
});

nativeTest("a missing glyph still counts as lost and cannot claim the requested label", async () => {
  const result = await redraw("𡃁", "flatten");
  expect(result.lost).toBe(1);
  expect(result.text).not.toContain("𡃁");
});

nativeTest("a long kana edit remains one searchable line across font chunks", async () => {
  const text = "夏の木".repeat(36);
  const result = await redraw(text, "flatten", undefined, 2);
  expect(result.text).toBe(text);
  expect(result.glyphs.at(-1)?.origin[0]).toBeCloseTo(264, 2);
});

nativeTest("an italic CJK fallback stays on the edited baseline", async () => {
  const result = await redraw("日本語", "annotations", undefined, 24, true);
  expect(result.text).toBe("日本語");
  expect(result.glyphs[1]!.origin).toEqual([74, 100]);
  expect(result.blue).toBeGreaterThan(600);
});

nativeTest("Latin ligatures inside a Han edit keep all their letters and one advance", async () => {
  const result = await redraw("栞 office fifi", "flatten");
  expect(result.lost).toBe(0);
  expect(result.text).toBe("栞 office fifi");
  // The c follows a single ffi glyph. Measuring its three letters separately
  // would shift the rest of the word to the right.
  const c = result.glyphs.find(g => g.text === "c");
  expect(c?.origin[0]).toBeCloseTo(115.952, 2);
});
