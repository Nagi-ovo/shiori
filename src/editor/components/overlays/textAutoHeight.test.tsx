import "../../../test/setupDom";
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { PDFDict, PDFDocument, PDFName, PDFRawStream, StandardFonts, decodePDFRawStream } from "pdf-lib";
import i18n from "../../../i18n";
import type { PageModel, TextOverlay } from "../../../pdf/model/types";
import { buildFreeText } from "../../../pdf/export/freeTextAnnotations";
import { OverlayDom } from "./OverlayDom";
import {
  computeTextAutoGrowRect,
  markTextBoxAutoHeight,
  minimumTextHeightPt,
} from "./textAutoHeight";

const page: PageModel = {
  id: "p1",
  sourceIndex: 0,
  rotation: 0,
  widthPt: 612,
  heightPt: 792,
};

function makeText(overrides: Partial<TextOverlay> = {}): TextOverlay {
  return {
    type: "text",
    id: "text-1",
    pageId: page.id,
    rect: { x: 100, y: 500, w: 180, h: 42 },
    text: "one\ntwo",
    fontSize: 14,
    color: "#2b2620",
    bold: false,
    italic: false,
    align: "left",
    fontFamily: "sans",
    ...overrides,
  };
}

beforeAll(async () => {
  await i18n.changeLanguage("en");
});

afterEach(() => {
  cleanup();
});

describe("textAutoHeight", () => {
  test("grows downward from the top edge and clamps inside page bounds", () => {
    expect(
      computeTextAutoGrowRect({
        rect: { x: 100, y: 500, w: 180, h: 42 },
        requiredHeightPt: 70,
        pageHeightPt: 792,
      }),
    ).toEqual({ x: 100, y: 472, w: 180, h: 70 });

    // Near the bottom of the page, stay inside [0, pageHeightPt].
    expect(
      computeTextAutoGrowRect({
        rect: { x: 100, y: 10, w: 180, h: 42 },
        requiredHeightPt: 80,
        pageHeightPt: 792,
      }),
    ).toEqual({ x: 100, y: 0, w: 180, h: 80 });

    // Grow-only: never shrink a taller box.
    expect(
      computeTextAutoGrowRect({
        rect: { x: 100, y: 500, w: 180, h: 90 },
        requiredHeightPt: 42,
        pageHeightPt: 792,
      }),
    ).toBeNull();
  });

  test("grows auto-sized text overlays on edit across zoom levels while leaving existing boxes intact", async () => {
    const autoHeights: number[] = [];
    const fresh = makeText({ text: "one\ntwo\nthree" });
    markTextBoxAutoHeight(fresh.rect);
    render(
      <OverlayDom
        overlay={fresh}
        page={page}
        scale={2.5}
        selected
        editing
        interactivePointerEvents="auto"
        onStartEdit={() => undefined}
        onCommitEdit={() => undefined}
        onPointerDown={() => undefined}
        onHandlePointerDown={() => undefined}
        onRotateHandlePointerDown={() => undefined}
        onTextAutoHeight={(_overlay, h) => autoHeights.push(h)}
        onMaybeSuppressEditDragBlur={() => false}
        now={1_000}
      />,
    );
    await waitFor(() => expect(autoHeights.length).toBeGreaterThan(0));
    expect(autoHeights[0]).toBeGreaterThan(63);
    cleanup();

    // Existing / manually-sized text overlay must not auto-grow.
    const existingHeights: number[] = [];
    render(
      <OverlayDom
        overlay={makeText({ rect: { x: 100, y: 500, w: 180, h: 24 }, text: "one\ntwo\nthree" })}
        page={page}
        scale={2.5}
        selected
        editing
        interactivePointerEvents="auto"
        onStartEdit={() => undefined}
        onCommitEdit={() => undefined}
        onPointerDown={() => undefined}
        onHandlePointerDown={() => undefined}
        onRotateHandlePointerDown={() => undefined}
        onTextAutoHeight={(_overlay, h) => existingHeights.push(h)}
        onMaybeSuppressEditDragBlur={() => false}
        now={1_000}
      />,
    );
    await new Promise((resolve) => window.setTimeout(resolve, 30));
    expect(existingHeights).toEqual([]);
  });

  test("exported FreeText appearance draws both lines inside the clip BBox across zoom levels", async () => {
    for (const scale of [1, 1.88, 2.5]) {
      const base = makeText({ text: "one\ntwo" });
      const grown =
        computeTextAutoGrowRect({
          rect: base.rect,
          requiredHeightPt: minimumTextHeightPt({
            text: base.text,
            fontSize: base.fontSize,
            scale,
          }),
          pageHeightPt: page.heightPt,
        }) ?? base.rect;
      const overlay: TextOverlay = { ...base, rect: grown };

      const doc = await PDFDocument.create();
      const pdfPage = doc.addPage([page.widthPt, page.heightPt]);
      const font = await doc.embedFont(StandardFonts.Helvetica);
      const fontName = pdfPage.node.newFontDictionary("SHelv", font.ref);
      const annotRef = buildFreeText(pdfPage, overlay, {
        entry: { name: fontName, font },
        family: "sans",
        bold: false,
        italic: false,
      });
      pdfPage.node.addAnnot(annotRef);
      const savedBytes = await doc.save();
      const loaded = await PDFDocument.load(savedBytes);
      const savedPage = loaded.getPage(0);
      const annots = savedPage.node.Annots();
      expect(annots?.size()).toBe(1);
      const annotDict = annots?.lookup(0, PDFDict);
      const ap = annotDict?.lookup(PDFName.of("AP"), PDFDict);
      const stream = ap?.lookup(PDFName.of("N"), PDFRawStream);
      if (!stream) throw new Error("Missing annotation appearance");
      const decoded = new TextDecoder().decode(decodePDFRawStream(stream).decode());
      // Both lines must be encoded in the appearance stream with positive baseline y inside BBox.
      const baselines = Array.from(decoded.matchAll(/1 0 0 1 [\d.-]+ ([\d.-]+) Tm/g)).map((m) =>
        Number(m[1]),
      );
      expect(baselines).toHaveLength(2);
      for (const y of baselines) {
        expect(y).toBeGreaterThan(0);
        expect(y).toBeLessThan(overlay.rect.h);
      }
      // Verify "one" (6f6e65) and "two" (74776f) are both painted.
      expect(decoded.toLowerCase()).toContain("<6f6e65>");
      expect(decoded.toLowerCase()).toContain("<74776f>");
    }
  });
});
