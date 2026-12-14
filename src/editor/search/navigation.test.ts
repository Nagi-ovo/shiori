import "../../test/setupDom";
import { describe, expect, test } from "bun:test";
import type { PageModel } from "../../pdf/model/types";
import type { SearchMatch } from "./findMatches";
import {
  pageJumpForSearchMatch,
  pageJumpForOffscreenSearchMatch,
  searchRevealTarget,
  searchViewportForElement,
} from "./navigation";

const pages: PageModel[] = [
  { id: "p1", sourceIndex: 0, rotation: 0, widthPt: 100, heightPt: 200 },
  { id: "p2", sourceIndex: 1, rotation: 0, widthPt: 100, heightPt: 200 },
  { id: "p3", sourceIndex: 2, rotation: 0, widthPt: 100, heightPt: 200 },
];

function match(pageId: string): SearchMatch {
  return {
    pageId,
    pageNumber: 1,
    index: 0,
    end: 6,
    snippet: { before: "", match: "needle", after: "" },
  };
}

describe("search navigation", () => {
  test("does not request a page jump when the matched page is already visible", () => {
    const root = document.createElement("div");
    root.append(visiblePageNode("p3", rect({ top: 120, bottom: 320 })));

    expect(pageJumpForOffscreenSearchMatch(match("p3"), pages, root)).toBeNull();
  });

  test("requests a page jump when the matched page is not visible", () => {
    const root = document.createElement("div");
    root.append(visiblePageNode("p3", rect({ top: 620, bottom: 820 })));

    expect(pageJumpForOffscreenSearchMatch(match("p3"), pages, root)).toEqual({
      pageId: "p3",
      index: 2,
    });
  });

  test("builds a page jump for the matched page", () => {
    expect(pageJumpForSearchMatch(match("p3"), pages)).toEqual({
      pageId: "p3",
      index: 2,
    });
  });

  test("returns null when a match points at a stale page id", () => {
    expect(pageJumpForSearchMatch(match("missing"), pages)).toBeNull();
  });

  test("a clipped page with oversized text is not the reader scrollport", () => {
    const scroller = document.createElement("div");
    scroller.dataset.shioriPdfScroller = "";
    scroller.style.overflowY = "auto";
    scroller.getBoundingClientRect = () =>
      rect({ top: 69, bottom: 680, left: 12, right: 402 });
    Object.defineProperties(scroller, {
      clientWidth: { value: 380 },
      clientHeight: { value: 611 },
    });
    const page = document.createElement("div");
    page.style.overflow = "clip";
    page.getBoundingClientRect = () => rect({ top: -337, bottom: 137 });
    Object.defineProperties(page, {
      clientHeight: { value: 474 },
      scrollHeight: { value: 1449 },
    });
    const layer = document.createElement("div");
    page.append(layer);
    scroller.append(page);
    expect(searchViewportForElement(layer)).toMatchObject({
      top: 69, bottom: 680, left: 12, right: 392,
    });
  });

  const reader = {
    viewportRect: rect({ left: 0, right: 380, top: 69, bottom: 680 }),
    viewportTop: 69,
    scrollTop: 575.5,
    scrollLeft: 0,
    maxScrollLeft: 0,
    panel: { left: 18, right: 372, top: 58, bottom: 668, height: 111 },
    pageRect: rect({ top: 0, bottom: 800 }),
  };

  test("uses the top of the entire highlight, independent of text order", () => {
    expect(searchRevealTarget({
      ...reader, panel: null, pageRect: rect({ top: 760, bottom: 1600 }),
      displayRects: [
        { x: 20, y: 180, w: 30, h: 10 },
        { x: 10, y: 120, w: 40, h: 10 },
      ],
    })?.offsetY).toBe(120);
  });

  test("an empty text layer cannot consume a reveal", () => {
    expect(searchRevealTarget({ ...reader, displayRects: [] })).toBeNull();
  });

  test("a visible result remains still, including one beside or above Find", () => {
    const panel = { ...reader.panel, left: 180, top: 114 };
    for (const { x, y } of [{ x: 260, y: 270 }, { x: 20, y: 130 }, { x: 240, y: 80 }]) {
      expect(searchRevealTarget({
        ...reader, panel,
        displayRects: [{ x, y, w: 40, h: 12 }],
      })).toEqual({ offsetY: null, scrollLeft: 0, edge: "top" });
    }
  });

  test("an offscreen result leaves the height actually covered by Find clear", () => {
    const displayRects = [{ x: 82, y: 720, w: 40, h: 12 }];
    expect(searchRevealTarget({ ...reader, displayRects, panel: null })?.offsetY).toBe(720);
    expect(searchRevealTarget({ ...reader, displayRects })?.offsetY).toBe(620);
    const panel = { ...reader.panel, height: 129 };
    expect(searchRevealTarget({ ...reader, displayRects, panel })?.offsetY).toBe(602);
  });

  test("Enter reveals a word behind Find even when just one pixel is covered", () => {
    for (const y of [93, 168]) {
      const target = searchRevealTarget({
        ...reader, displayRects: [{ x: 82, y, w: 27, h: 8 }],
      });
      expect(target).toEqual({ offsetY: y - 100, scrollLeft: 0, edge: "top" });
    }
  });

  test("reveals a wrapped result with a partly clipped second line", () => {
    expect(searchRevealTarget({
      ...reader, panel: null,
      viewportRect: rect({ top: 0, bottom: 500 }), viewportTop: 0,
      displayRects: [
        { x: 190, y: 460, w: 40, h: 14 },
        { x: 10, y: 487, w: 40, h: 14 },
      ],
    })?.offsetY).toBe(460);
  });

  test("makes room for the last line before spending the gap on context", () => {
    // 511 px are usable. Canvas leaves 24 px by default.
    for (const h of [504, 711]) {
      expect(searchRevealTarget({
        ...reader, displayRects: [{ x: 80, y: 360, w: 60, h }],
      })?.offsetY).toBe(360 - 100 + 24 - Math.max(0, 511 - h));
    }
  });

  test("a clamped first heading moves only the panel, even after a return", () => {
    const displayRects = [{ x: 50, y: 45, w: 74, h: 10 }];
    const firstPage = { ...reader, displayRects, scrollTop: 0, pageRect: rect({ top: 110, bottom: 584 }) };
    expect(searchRevealTarget(firstPage)).toEqual({ offsetY: null, scrollLeft: 0, edge: "bottom" });
    const returned = searchRevealTarget({
      ...firstPage, scrollTop: 447.5, pageRect: rect({ top: -337.5, bottom: 136.5 }),
    });
    expect(returned?.edge).toBe("bottom");
    // After clamping, the entire heading must be on screen.
    if (returned?.offsetY == null) throw new Error("Expected to return to the first heading");
    const y = 155 - Math.max(0, 41 + returned.offsetY - 24);
    expect(y).toBeGreaterThanOrEqual(69);
    expect(y + 10).toBeLessThan(557);
    expect(searchRevealTarget({
      ...firstPage, displayRects: [{ x: 50, y: 460, w: 74, h: 10 }],
    })).toEqual({ offsetY: null, scrollLeft: 0, edge: "top" });
  });

  test("horizontal reveal respects both limits and avoids a second vertical jump", () => {
    const zoomed = { ...reader, scrollLeft: 300, maxScrollLeft: 482 };
    const atX = (x: number, w = 48) => searchRevealTarget({
      ...zoomed, displayRects: [{ x, y: 248, w, h: 22 }],
    });
    expect(atX(-293)).toEqual({ offsetY: null, scrollLeft: 0, edge: "top" });
    expect(atX(514)?.scrollLeft).toBe(482);
    expect(atX(20)?.scrollLeft).toBe(300);
    expect(atX(322, 58)?.scrollLeft).toBe(300);
    expect(atX(345)?.scrollLeft).toBeGreaterThanOrEqual(313);
    expect(atX(-90, 694)?.scrollLeft).toBe(210);
  });

  test("checks cover at the horizontal destination, not the old pan position", () => {
    expect(searchRevealTarget({
      ...reader, scrollLeft: 482, maxScrollLeft: 482,
      displayRects: [{ x: -303, y: 93, w: 65, h: 18 }],
    })).toEqual({ offsetY: -7, scrollLeft: 155, edge: "top" });
  });

  test("accounts for a visible area shifted by a phone keyboard", () => {
    expect(searchRevealTarget({
      ...reader, viewportRect: rect({ top: 176, bottom: 420 }), panel: null,
      displayRects: [{ x: 50, y: 150, w: 30, h: 14 }],
    })?.offsetY).toBe(43);
  });
});

function visiblePageNode(pageId: string, pageRect: DOMRect): HTMLElement {
  const scroller = document.createElement("div");
  scroller.style.overflowY = "auto";
  Object.defineProperty(scroller, "clientHeight", {
    configurable: true,
    value: 500,
  });
  Object.defineProperty(scroller, "scrollHeight", {
    configurable: true,
    value: 1000,
  });
  scroller.getBoundingClientRect = () =>
    rect({ top: 0, bottom: 500, left: 0, right: 600 });

  const page = document.createElement("div");
  page.dataset.shioriPageId = pageId;
  page.getBoundingClientRect = () => pageRect;
  scroller.append(page);
  return scroller;
}

function rect({
  top,
  bottom,
  left = 0,
  right = 600,
}: {
  top: number;
  bottom: number;
  left?: number;
  right?: number;
}): DOMRect {
  return {
    top,
    bottom,
    left,
    right,
    x: left,
    y: top,
    width: right - left,
    height: bottom - top,
    toJSON: () => ({}),
  };
}
