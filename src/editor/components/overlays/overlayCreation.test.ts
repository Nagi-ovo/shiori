import "../../../test/setupDom";
import { describe, expect, test } from "bun:test";
import type { SavedSignature } from "../../../storage/signatures";
import type { PageModel, ToolId } from "../../../pdf/model/types";
import type { AnnotationDefaults, Store } from "../../store/store";
import { STAMP_DEFAULT_SIZE_PT } from "./overlayConstants";
import {
  NOTE_DEFAULT_HEIGHT_PT,
  NOTE_DEFAULT_WIDTH_PT,
} from "../../../pdf/model/note";
import { createKeyboardOverlay, finishCreationDrag, isCreationDrag } from "./overlayCreation";

const page: PageModel = {
  id: "page-1",
  sourceIndex: 0,
  rotation: 0,
  widthPt: 200,
  heightPt: 300,
};

const annotDefaults = {
  textMarkupTool: "highlight",
  highlightColor: "#fff08a",
  highlightOpacity: 0.45,
  underlineColor: "#4f46e5",
  underlineOpacity: 1,
  strikethroughColor: "#ef4444",
  strikethroughOpacity: 1,
  inkColor: "#111827",
  inkWidth: 3,
  stampKind: "check",
  stampColor: "#16a34a",
  stampStrokeWidth: 2,
  rectColor: "#2563eb",
  rectStrokeWidth: 1.5,
  rectFill: null,
  noteColor: "#facc15",
  calloutColor: "#facc15",
} satisfies AnnotationDefaults;

const textDefaults = {
  fontSize: 16,
  color: "#111827",
  bold: false,
  italic: false,
  align: "left",
  fontFamily: "sans",
} satisfies Store["textDefaults"];

function makeId() {
  let next = 0;
  return () => {
    next += 1;
    return `overlay-${next}`;
  };
}

describe("overlay creation gestures", () => {
  test("recognizes only creation drag kinds", () => {
    expect(isCreationDrag({ kind: "ink", points: [] })).toBe(true);
    expect(
      isCreationDrag({
        kind: "marquee",
        startX: 0,
        startY: 0,
        curX: 1,
        curY: 1,
        additive: false,
      }),
    ).toBe(false);
    expect(isCreationDrag({ kind: "none" })).toBe(false);
  });

  test("returns no overlay for a one-point ink gesture", () => {
    const result = finishCreationDrag({
      drag: { kind: "ink", points: [{ x: 10, y: 20 }] },
      page,
      scale: 1,
      annotDefaults,
      textDefaults,
      activeSignature: null,
      makeId: makeId(),
    });

    expect(result).toEqual({ kind: "none" });
  });

  test("creates ink paths in PDF user space", () => {
    const result = finishCreationDrag({
      drag: {
        kind: "ink",
        points: [
          { x: 10, y: 20 },
          { x: 30, y: 40 },
        ],
      },
      page,
      scale: 1,
      annotDefaults,
      textDefaults,
      activeSignature: null,
      makeId: makeId(),
    });

    expect(result.kind).toBe("overlay");
    if (result.kind !== "overlay") return;
    expect(result.overlay).toMatchObject({
      type: "ink",
      id: "overlay-1",
      pageId: page.id,
      color: annotDefaults.inkColor,
      width: annotDefaults.inkWidth,
      paths: [
        [
          { x: 10, y: 280 },
          { x: 30, y: 260 },
        ],
      ],
    });
  });

  test("returns highlight geometry for the merge pipeline", () => {
    const result = finishCreationDrag({
      drag: { kind: "highlight", startX: 10, startY: 20, curX: 50, curY: 70 },
      page,
      scale: 1,
      annotDefaults,
      textDefaults,
      activeSignature: null,
      makeId: makeId(),
    });

    expect(result).toEqual({
      kind: "highlight",
      rect: { x: 10, y: 230, w: 40, h: 50 },
    });
  });

  test("preserves small-click defaults for stamp, text, and note", () => {
    const id = makeId();
    const stamp = finishCreationDrag({
      drag: { kind: "stamp", startX: 40, startY: 80, curX: 41, curY: 81 },
      page,
      scale: 1,
      annotDefaults,
      textDefaults,
      activeSignature: null,
      makeId: id,
    });
    const text = finishCreationDrag({
      drag: { kind: "text", startX: 20, startY: 30, curX: 21, curY: 31 },
      page,
      scale: 1,
      annotDefaults,
      textDefaults,
      activeSignature: null,
      makeId: id,
    });
    const note = finishCreationDrag({
      drag: { kind: "note", startX: 60, startY: 90, curX: 61, curY: 91 },
      page,
      scale: 1,
      annotDefaults,
      textDefaults,
      activeSignature: null,
      makeId: id,
    });

    expect(stamp.kind).toBe("overlay");
    expect(text.kind).toBe("overlay");
    expect(note.kind).toBe("overlay");
    if (
      stamp.kind !== "overlay" ||
      text.kind !== "overlay" ||
      note.kind !== "overlay"
    ) {
      return;
    }

    expect(stamp.overlay).toMatchObject({
      type: "stamp",
      id: "overlay-1",
      rect: {
        x: 40 - STAMP_DEFAULT_SIZE_PT / 2,
        y: 300 - 80 - STAMP_DEFAULT_SIZE_PT / 2,
        w: STAMP_DEFAULT_SIZE_PT,
        h: STAMP_DEFAULT_SIZE_PT,
      },
      kind: annotDefaults.stampKind,
    });
    expect(text).toMatchObject({
      kind: "overlay",
      edit: true,
      focus: true,
      clearEditingFirst: true,
    });
    expect(text.overlay).toMatchObject({
      type: "text",
      id: "overlay-2",
      rect: { x: 20, y: 228, w: 180, h: 42 },
      fontSize: textDefaults.fontSize,
      fontFamily: textDefaults.fontFamily,
    });
    expect(note).toMatchObject({
      kind: "overlay",
      edit: true,
      focus: true,
    });
    expect(note.overlay).toMatchObject({
      type: "note",
      id: "overlay-3",
      rect: { x: 60, y: 116, w: 168, h: 94 },
      color: annotDefaults.noteColor,
    });
    if (note.overlay.type !== "note") return;
    expect(note.overlay.createdAt).toEqual(expect.any(Number));
  });

  test("keeps the canonical PDF note size across zoom and page rotation", () => {
    for (const rotation of [0, 90, 180, 270] as const) {
      for (const scale of [0.75, 1, 2]) {
        const result = finishCreationDrag({
          drag: { kind: "note", startX: 40, startY: 50, curX: 41, curY: 51 },
          page: { ...page, rotation },
          scale,
          annotDefaults,
          textDefaults,
          activeSignature: null,
          makeId: makeId(),
        });

        expect(result.kind).toBe("overlay");
        if (result.kind !== "overlay" || result.overlay.type !== "note") {
          continue;
        }
        expect(result.overlay.rect.w).toBeCloseTo(NOTE_DEFAULT_WIDTH_PT, 8);
        expect(result.overlay.rect.h).toBeCloseTo(NOTE_DEFAULT_HEIGHT_PT, 8);
      }
    }
  });
});

describe("placing an annotation without a pointer", () => {
  const sheet = { ...page, widthPt: 400, heightPt: 600 };
  const defaults = {
    page: sheet,
    scale: 1,
    annotDefaults,
    textDefaults,
    activeSignature: null,
    makeId: makeId(),
  };
  const signature = {
    kind: "image",
    name: "Signature",
    id: "ink",
    width: 300,
    height: 100,
    aspectRatio: 3,
    dataUrl: "data:image/png;base64,AA==",
    mimeType: "image/png",
    createdAt: 1,
    updatedAt: 1,
  } satisfies SavedSignature;

  // The DOM test environment has no layout. The page is only partly visible,
  // starting at the top left of the scrollport unless positioned otherwise.
  function reader({
    viewport = new window.DOMRect(50, 80, 400, 280),
    paper = new window.DOMRect(50, 80, 400, 600),
  } = {}) {
    const column = document.createElement("div");
    column.dataset.shioriDocumentColumn = "";
    const scroller = column.appendChild(document.createElement("div"));
    scroller.dataset.shioriPdfScroller = "";
    scroller.getBoundingClientRect = () => viewport;
    Object.defineProperties(scroller, {
      clientWidth: { value: viewport.width },
      clientHeight: { value: viewport.height },
    });
    const surface = scroller.appendChild(document.createElement("div"));
    surface.dataset.shioriPageId = sheet.id;
    surface.getBoundingClientRect = () => paper;
    return { scroller, column };
  }

  test("centers editable text and a stamp by their visible bounds", () => {
    const { scroller } = reader();
    expect(createKeyboardOverlay({ ...defaults, scroller, tool: "text" })).toMatchObject({
      kind: "overlay",
      edit: true,
      overlay: { type: "text", rect: { x: 110, y: 439, w: 180, h: 42 } },
    });
    expect(createKeyboardOverlay({ ...defaults, scroller, tool: "stamp" })).toMatchObject({
      kind: "overlay",
      overlay: { type: "stamp", rect: { x: 193, y: 453, w: 14, h: 14 } },
    });
  });

  test("keeps a note's PDF dimensions on a rotated page", () => {
    const { scroller } = reader({ paper: new window.DOMRect(50, 80, 600, 400) });
    expect(createKeyboardOverlay({
      ...defaults, page: { ...sheet, rotation: 90 }, scroller, tool: "note",
    })).toMatchObject({
      kind: "overlay",
      edit: true,
      overlay: { type: "note", rect: { x: 56, y: 153, w: 168, h: 94 } },
    });
  });

  test("accounts for the live zoom transform during a pan", () => {
    // Painted at 3× while the editor is at 2×. The visible center is
    // (450, 300) client pixels into the sheet.
    const { scroller } = reader({ paper: new window.DOMRect(-200, -80, 1200, 1800) });
    expect(createKeyboardOverlay({
      ...defaults, scroller, scale: 2, tool: "stamp",
    })).toMatchObject({ overlay: { rect: { x: 143, y: 493, w: 14, h: 14 } } });
  });

  test("allows for a floating inspector at the top", () => {
    const { scroller, column } = reader();
    const inspector = column.appendChild(document.createElement("div"));
    inspector.dataset.shioriFloatingInspector = "";
    inspector.dataset.placement = "top";
    inspector.getBoundingClientRect = () => new window.DOMRect(62, 92, 376, 72);
    expect(createKeyboardOverlay({ ...defaults, scroller, tool: "rect" })).toMatchObject({
      overlay: { rect: { x: 128, y: 370, w: 144, h: 96 } },
    });
  });

  test("fits a saved signature without distorting it and narrows text without crushing it", () => {
    const { scroller } = reader({ viewport: new window.DOMRect(50, 80, 144, 200) });
    expect(createKeyboardOverlay({
      ...defaults, scroller, tool: "signature", activeSignature: signature,
    })).toMatchObject({
      overlay: { type: "image", source: "signature", rect: { x: 12, y: 480, w: 120, h: 40 } },
    });
    expect(createKeyboardOverlay({ ...defaults, scroller, tool: "text" })).toMatchObject({
      overlay: { rect: { x: 12, y: 479, w: 120, h: 42 } },
    });
    expect(createKeyboardOverlay({ ...defaults, scroller, tool: "note" }).kind).toBe("unavailable");
  });

  test("declines a sliver or a hidden page, even with a different page in view", () => {
    for (const top of [344, 400]) {
      const { scroller } = reader({ paper: new window.DOMRect(50, top, 400, 600) });
      const other = scroller.appendChild(document.createElement("div"));
      other.dataset.shioriPageId = "other";
      other.getBoundingClientRect = () => new window.DOMRect(50, 80, 400, 240);
      expect(createKeyboardOverlay({ ...defaults, scroller, tool: "rect" }).kind).toBe("unavailable");
    }
  });

  test("unsupported tools and an unarmed signature leave Enter alone", () => {
    const { scroller } = reader();
    const tools: ToolId[] = ["ink", "select", "highlight", "underline", "strikethrough", "callout", "signature"];
    for (const tool of tools) {
      expect(createKeyboardOverlay({ ...defaults, scroller, tool }).kind).toBe("none");
    }
  });

  test("a tap still leaves no stray box and centers a saved signature at the pointer", () => {
    const tap = { startX: 100, startY: 150, curX: 100, curY: 150 };
    expect(finishCreationDrag({ ...defaults, drag: { kind: "rect", ...tap } }).kind).toBe("none");
    expect(finishCreationDrag({ ...defaults, drag: { kind: "signature", ...tap } }).kind).toBe("none");
    expect(finishCreationDrag({
      ...defaults, drag: { kind: "signature", ...tap }, activeSignature: signature,
    })).toMatchObject({ overlay: { rect: { x: 10, y: 420, w: 180, h: 60 } } });
  });

  test("keeps point-based default text box dimensions across actual size, fit width, and 250% zoom", () => {
    for (const scale of [1, 1.88, 2.5]) {
      const { scroller } = reader({
        viewport: new window.DOMRect(0, 0, 1200, 800),
        paper: new window.DOMRect(0, 0, sheet.widthPt * scale, sheet.heightPt * scale),
      });
      const keyboard = createKeyboardOverlay({ ...defaults, scale, scroller, tool: "text" });
      expect(keyboard.kind).toBe("overlay");
      if (keyboard.kind !== "overlay" || keyboard.overlay.type !== "text") continue;
      expect(keyboard.overlay.rect.w).toBeCloseTo(180, 6);
      expect(keyboard.overlay.rect.h).toBeCloseTo(42, 6);

      const tap = finishCreationDrag({
        ...defaults,
        scale,
        drag: { kind: "text", startX: 20 * scale, startY: 30 * scale, curX: 21 * scale, curY: 31 * scale },
      });
      expect(tap.kind).toBe("overlay");
      if (tap.kind !== "overlay" || tap.overlay.type !== "text") continue;
      expect(tap.overlay.rect.w).toBeCloseTo(180, 6);
      expect(tap.overlay.rect.h).toBeCloseTo(42, 6);
    }

    // A tap at the page edge must not put the enlarged box off the sheet.
    expect(finishCreationDrag({
      ...defaults, scale: 2.5,
      drag: { kind: "text", startX: 990, startY: 1490, curX: 990, curY: 1490 },
    })).toMatchObject({ overlay: { rect: { x: 220, y: 0, w: 180, h: 42 } } });

    // A deliberately dragged box preserves exact user dimensions without auto-grow.
    const dragged = finishCreationDrag({
      ...defaults,
      scale: 2,
      drag: { kind: "text", startX: 40, startY: 60, curX: 240, curY: 110 },
    });
    expect(dragged.kind).toBe("overlay");
    if (dragged.kind === "overlay" && dragged.overlay.type === "text") {
      expect(dragged.overlay.rect).toEqual({ x: 20, y: 545, w: 100, h: 25 });
    }
  });

  test("scales default text box height up for larger font defaults and keeps PDF size when rotated", () => {
    const { scroller } = reader({
      viewport: new window.DOMRect(0, 0, 1000, 800),
      paper: new window.DOMRect(0, 0, 600, 400),
    });
    const largeFont = createKeyboardOverlay({
      ...defaults,
      scroller,
      tool: "text",
      textDefaults: { ...textDefaults, fontSize: 36 },
    });
    expect(largeFont.kind).toBe("overlay");
    if (largeFont.kind === "overlay" && largeFont.overlay.type === "text") {
      expect(largeFont.overlay.rect.h).toBeGreaterThanOrEqual(58);
    }

    const narrow = reader({
      viewport: new window.DOMRect(0, 0, 600, 320),
      paper: new window.DOMRect(0, 0, 1500, 1000),
    });
    expect(createKeyboardOverlay({
      ...defaults, page: { ...sheet, rotation: 90 },
      scale: 2.5, scroller: narrow.scroller, tool: "text",
    })).toMatchObject({ kind: "overlay", overlay: { rect: { w: 118.4, h: 42 } } });

    const rotated = createKeyboardOverlay({
      ...defaults,
      page: { ...sheet, rotation: 90 },
      scroller,
      tool: "text",
    });
    expect(rotated.kind).toBe("overlay");
    if (rotated.kind === "overlay" && rotated.overlay.type === "text") {
      expect(rotated.overlay.rect.w).toBeCloseTo(180, 6);
      expect(rotated.overlay.rect.h).toBeCloseTo(42, 6);
    }
  });
});
