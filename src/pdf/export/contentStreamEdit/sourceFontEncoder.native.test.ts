import { expect, test } from "bun:test";
import fontkit from "@pdf-lib/fontkit";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { PDFDict, PDFDocument, PDFName } from "pdf-lib";
import { NATIVE_PDFIUM_LIBRARY, openPdfium } from "../../../../scripts/pdf-inplace/nativePdfium";
import { model, overlay } from "../contentText/fixtures.test-support";
import { exportPdf, type ExportMode } from "../exportPdf";

const nativeTest = test.skipIf(!existsSync(NATIVE_PDFIUM_LIBRARY));

// A real A, B and fi subset. An extra extraction label can name a missing
// glyph or alias the real B. Only the original codes have a glyph to show.
async function subset(extra?: string) {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const font = await doc.embedFont(
    await readFile("node_modules/@docx-editor.dev/fonts/assets/LiberationSans-Regular.ttf"),
    { subset: true },
  );
  doc.addPage([300, 200]).drawText("A", { font, size: 24, x: 50, y: 100 });
  const pairs = [
    `${font.encodeText("A")} <0041>`,
    `${font.encodeText("B")} <0042>`,
    `${font.encodeText("ﬁ")} <00660069>`,
  ];
  if (extra) pairs.unshift(extra);
  const pdf = await PDFDocument.load(await doc.save());
  const { context } = pdf;
  const dict = context.lookup(font.ref, PDFDict);
  const cmap = `${pairs.length} beginbfchar\n${pairs.join("\n")}\nendbfchar`;
  dict.set(PDFName.of("ToUnicode"), context.register(context.flateStream(cmap)));
  return pdf.save();
}

function read(bytes: Uint8Array) {
  const pdfium = openPdfium(NATIVE_PDFIUM_LIBRARY);
  try {
    const { text, glyphs, pixels } = pdfium.inspectPage(bytes, 0, true);
    return {
      text: text.normalize("NFKC"),
      origin: glyphs[0]?.origin,
      fonts: [...new Set(glyphs.map((glyph) => glyph.fontHash))],
      ink: pixels!.some((value, i) => i % 4 === 0 && value < 200),
      raster: createHash("sha256").update(pixels!).digest("hex"),
    };
  } finally {
    pdfium.close();
  }
}

async function recolor(source: Uint8Array, text: string, mode: ExportMode = "flatten", align: "left" | "right" = "left") {
  const rect = { x: 50, y: 95, w: 40, h: 26 };
  const edit = overlay({
    rect, coverRects: [rect], sourceBaselinesPt: [100], fontSize: 24,
    fontFamily: "sans", originalText: "A", text, align,
  });
  // Exercise source-font redraw after excision, including review exports.
  edit.color = "#33506e";
  const result = await exportPdf(source, model([edit]), {
    mode,
    ...(/\p{Script=Han}/u.test(text) && {
      unicodeFontBytes: await readFile("src/assets/fonts/NotoSansSC-Regular.otf"),
      unicodeJpFontBytes: await readFile("src/assets/fonts/NotoSansJP-Regular.otf"),
    }),
  });
  expect(result.lostChars).toBe(0);
  return read(result.bytes);
}

for (const mode of ["annotations", "flatten"] as const) {
  nativeTest(`a label for an absent X cannot erase a recolored edit or paint .notdef (${mode})`, async () => {
    const expected = await recolor(await subset(), "X", mode);
    expect(expected.text).toBe("X");
    expect(expected.ink).toBe(true);
    for (const code of ["fffc", "0000"]) {
      const output = await recolor(await subset(`<${code}> <0058>`), "X", mode);
      expect(output.text).toBe("X");
      expect(output.raster).toBe(expected.raster);
    }
  });
}

nativeTest("a missing code cannot shadow a real subset glyph with the same label", async () => {
  const source = await subset("<0000> <0042>");
  const expected = await recolor(await subset(), "B");
  const output = await recolor(source, "B");
  expect(output.text).toBe("B");
  expect(output.fonts).toEqual(read(source).fonts);
  expect(output.raster).toBe(expected.raster);
});

nativeTest("a verified fi ligature stays searchable and in its original face", async () => {
  const source = await subset();
  const output = await recolor(source, "fi", "flatten", "right");
  expect(output.text).toBe("fi");
  // Liberation Sans fi advances 500 units. Right edge 90 minus 12 pt.
  expect(output.origin?.[0]).toBeCloseTo(78, 2);
  expect(output.ink).toBe(true);
  expect(output.fonts).toEqual(read(source).fonts);
});

nativeTest("a spurious Han label still draws the entire replacement in the bundled face", async () => {
  const expected = await recolor(await subset(), "河");
  expect(expected.ink).toBe(true);
  const output = await recolor(await subset("<fffc> <6cb3>"), "河");
  expect(output.raster).toBe(expected.raster);
});

nativeTest("an absent glyph on a later line switches the entire edit to the bundled face", async () => {
  const expected = await recolor(await subset(), "B\nX");
  const output = await recolor(await subset("<fffc> <0058>"), "B\nX");
  expect(output.text.replace(/\s/g, "")).toBe("BX");
  expect(output.fonts).toEqual(expected.fonts);
  expect(output.raster).toBe(expected.raster);
});
