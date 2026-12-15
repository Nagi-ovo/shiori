import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { openCoreDocument, resolveCoreFiles } from "../../../cli/src/coreEngine";
import { pageTextFromPdfiumGlyphs } from "../../pdf/engine/pdfiumText";
import { fixture, model, overlay } from "../../pdf/export/contentText/fixtures.test-support";
import { exportPdf } from "../../pdf/export/exportPdf";
import { textContentToDisplayTextRuns } from "../textSelection/highlightRects";
import { inferContentTextStyle } from "./textHighlightGeometry";

const coreTest = test.skipIf(!existsSync(resolveCoreFiles().addon));

async function redraw(text: string, bold: boolean, italic: boolean, offline = false) {
  const { doc } = await fixture("BT /F1 24 Tf 50 100 Td (A) Tj ET");
  const rect = { x: 50, y: 94, w: 240, h: 28 };
  const edit = overlay({
    rect, coverRects: [{ ...rect, w: 14.4 }], fontSize: 24, fontFamily: "sans",
    sourceBaselinesPt: [100], originalText: "A", text,
  });
  Object.assign(edit, { bold, italic, color: "#33506e" });
  const book = model([edit]);
  return exportPdf(await doc.save(), book, {
    mode: "flatten",
    unicodeFontBytes: await readFile("src/assets/fonts/NotoSansSC-Regular.otf"),
    unicodeJpFontBytes: await readFile("src/assets/fonts/NotoSansJP-Regular.otf"),
    inPlaceFallback: {
      async loadFont(name) {
        if (offline) throw Error("offline");
        return readFile(`src/assets/fonts/${name}`);
      },
    },
  });
}

async function reopen(text: string, bold: boolean, italic: boolean, offline = false) {
  const saved = await redraw(text, bold, italic, offline);
  const reader = openCoreDocument(saved.bytes);
  try {
    const { content, fontNames } = pageTextFromPdfiumGlyphs(reader.glyphs(0), null);
    const runs = textContentToDisplayTextRuns(content, model([]).pages[0]!, 1, fontNames)
      .filter(run => run !== null);
    expect(runs.map(run => run.text).join("")).toBe(text);
    return inferContentTextStyle(runs, [{ x: 50, y: 94, w: 240, h: 28 }], {
      fontSize: 14, color: "#000000", bold: false, italic: false, align: "left", fontFamily: "sans",
    });
  } finally {
    reader.close();
  }
}

for (const [text, bold, italic] of [
  ["河", true, false],
  ["日本語", false, true],
  ["한글", true, true],
] as const) {
  coreTest(`editing a saved ${text} again starts with the painted style and point size`, async () => {
    expect(await reopen(text, bold, italic)).toMatchObject({ bold, italic, fontSize: 24 });
  });
}

coreTest("using the regular face offline never labels its outlines bold", async () => {
  expect(await reopen("河", true, false, true)).toMatchObject({ bold: false, italic: false, fontSize: 24 });
});

coreTest("a second edit of a saved italic line removes the old text without shifting its letters", async () => {
  const saved = await redraw("河山", false, true);
  const reader = openCoreDocument(saved.bytes);
  const glyphs = reader.glyphs(0).filter(g => !g.generated);
  reader.close();
  expect(glyphs.map(g => g.text)).toEqual(["河", "山"]);
  expect(glyphs[0]!.origin[0]).toBeCloseTo(50, 3);
  expect(glyphs[1]!.origin[0]).toBeCloseTo(74, 3);
  // Use the reader's selection plus the ordinary 0.8 pt cover padding.
  const rect = { x: 49.2, y: 95, w: glyphs[1]!.end[0] - 50 + 1.6, h: 27 };
  const second = overlay({
    rect, coverRects: [rect], fontSize: 24, sourceBaselinesPt: [100],
    fontFamily: "sans", originalText: "河山", text: "川", italic: true, color: "#33506e",
  });
  second.color = "#b13a2e";
  const next = await exportPdf(saved.bytes, model([second]), {
    mode: "flatten",
    unicodeFontBytes: await readFile("src/assets/fonts/NotoSansSC-Regular.otf"),
  });
  const reopened = openCoreDocument(next.bytes);
  try {
    expect(reopened.glyphs(0).map(g => g.text).join("").trim()).toBe("川");
    expect(next.contentTextOutcomes[0]?.fallback?.excised).toBe(true);
  } finally {
    reopened.close();
  }
});
