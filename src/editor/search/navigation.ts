import type { PageModel } from "../../pdf/model/types";
import type { DisplayRect } from "../textSelection/highlightRects";
import type { SearchMatch } from "./findMatches";

export type SearchPageJump = {
  pageId: string;
  index: number;
};

type RectLike = Pick<DOMRect, "bottom" | "left" | "right" | "top">;

const VISIBLE_EDGE_TOLERANCE_PX = 2;
const SCROLLABLE_OVERFLOW = /auto|scroll|overlay/i;

export function pageJumpForSearchMatch(
  match: SearchMatch,
  pages: PageModel[],
): SearchPageJump | null {
  const index = pages.findIndex((page) => page.id === match.pageId);
  if (index < 0) return null;
  return { pageId: match.pageId, index };
}

export function pageJumpForOffscreenSearchMatch(
  match: SearchMatch,
  pages: PageModel[],
  root: ParentNode = document,
): SearchPageJump | null {
  const jump = pageJumpForSearchMatch(match, pages);
  if (!jump) return null;
  const pageNode = searchPageElement(match.pageId, root);
  if (!pageNode) return jump;
  return isElementVisibleInScrollport(pageNode) ? null : jump;
}

export type SearchPanelEdge = "top" | "bottom";

type SearchRevealInput = {
  displayRects: readonly DisplayRect[];
  pageRect: RectLike;
  viewportRect: RectLike;
  /** The reader's origin can be above the visual viewport on a phone. */
  viewportTop: number;
  scrollTop: number;
  scrollLeft: number;
  maxScrollLeft: number;
  /** Fixed positioning area and actual height of the current result panel. */
  panel: (RectLike & { height: number }) | null;
};

type SearchRevealTarget = {
  offsetY: number | null;
  scrollLeft: number;
  edge: SearchPanelEdge;
};

// Canvas already leaves this much context above a page destination.
const PAGE_JUMP_GAP = 24;

/** Plan both axes from the same measurement. A horizontal pan can change
 * whether the highlight ends up beneath the floating Find panel. */
export function searchRevealTarget({
  displayRects, pageRect, viewportRect: view, viewportTop,
  scrollTop, scrollLeft, maxScrollLeft, panel,
}: SearchRevealInput): SearchRevealTarget | null {
  if (!displayRects.length) return null;
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const r of displayRects) {
    left = Math.min(left, pageRect.left + r.x);
    right = Math.max(right, pageRect.left + r.x + r.w);
    top = Math.min(top, pageRect.top + r.y);
    bottom = Math.max(bottom, pageRect.top + r.y + r.h);
  }

  const space = view.right - view.left - (right - left);
  const gap = Math.min(PAGE_JUMP_GAP, Math.max(0, space));
  let nextLeft = scrollLeft;
  if (left < view.left || space < 0) nextLeft += left - view.left - gap;
  else if (right > view.right) nextLeft += right - view.right + gap;
  nextLeft = Math.max(0, Math.min(maxScrollLeft, nextLeft));

  let edge: SearchPanelEdge = "top";
  let clearTop = view.top;
  let clearBottom = view.bottom;
  if (panel) {
    const dx = nextLeft - scrollLeft;
    const inPanelColumn = displayRects.some((r) => {
      const x = pageRect.left + r.x - dx;
      return x < panel.right && x + r.w > panel.left;
    });
    const visibleAbove = top >= view.top && bottom <= panel.top;
    if (inPanelColumn && !visibleAbove) {
      const panelEnd = panel.top + panel.height;
      // Even scrollTop zero cannot bring a first-page heading below Find.
      // Move the panel instead, without replacing its focused input.
      if (top + scrollTop < panelEnd && panel.bottom - panel.height > view.top) {
        edge = "bottom";
        clearBottom = Math.min(view.bottom, panel.bottom - panel.height);
      } else {
        clearTop = Math.max(view.top, panelEnd);
      }
    }
  }
  const target = { edge, scrollLeft: nextLeft };
  if (top >= clearTop && bottom <= clearBottom) return { ...target, offsetY: null };

  // Use the usual margin only if the entire match will fit. For a passage
  // taller than the free area, show its start.
  const room = clearBottom - clearTop - (bottom - top);
  const context = Math.min(PAGE_JUMP_GAP, Math.max(0, room));
  const offsetY = top - pageRect.top - (clearTop - viewportTop) + PAGE_JUMP_GAP - context;
  return { ...target, offsetY };
}

export function searchViewportForElement(element: HTMLElement) {
  const scroller = nearestScrollContainer(element);
  const box = scroller?.getBoundingClientRect();
  const viewportTop = box?.top ?? 0;
  const left = box?.left ?? 0;
  const viewport = window.visualViewport;
  const visibleLeft = viewport?.offsetLeft ?? 0;
  const visibleTop = viewport?.offsetTop ?? 0;
  // clientWidth excludes the reserved scrollbar gutter.
  const width = scroller?.clientWidth || box?.width || window.innerWidth;
  const height = scroller?.clientHeight || box?.height || window.innerHeight;
  return {
    scroller, viewportTop,
    top: Math.max(visibleTop, viewportTop),
    left: Math.max(visibleLeft, left),
    right: Math.min(left + width, visibleLeft + (viewport?.width ?? window.innerWidth)),
    bottom: Math.min(viewportTop + height, visibleTop + (viewport?.height ?? window.innerHeight)),
  };
}

function searchPageElement(
  pageId: string,
  root: ParentNode,
): HTMLElement | null {
  const candidates = root.querySelectorAll<HTMLElement>("[data-shiori-page-id]");
  for (const node of candidates) {
    if (node.dataset.shioriPageId === pageId) return node;
  }
  return null;
}

function isElementVisibleInScrollport(element: HTMLElement): boolean {
  return rectIntersects(
    element.getBoundingClientRect(),
    searchViewportForElement(element),
  );
}

function nearestScrollContainer(element: HTMLElement): HTMLElement | null {
  // Clipped PDF pages can have oversized text layers and a scrollHeight
  // much larger than their visible height. Only the reader can scroll.
  const reader = element.closest<HTMLElement>("[data-shiori-pdf-scroller]");
  if (reader) return reader;
  let current = element.parentElement;
  while (current) {
    const overflow = window.getComputedStyle(current).overflowY || current.style.overflowY;
    if (SCROLLABLE_OVERFLOW.test(overflow)) return current;
    current = current.parentElement;
  }
  return null;
}

function rectIntersects(rect: RectLike, viewport: RectLike): boolean {
  return (
    rect.bottom > viewport.top + VISIBLE_EDGE_TOLERANCE_PX &&
    rect.top < viewport.bottom - VISIBLE_EDGE_TOLERANCE_PX &&
    rect.right > viewport.left + VISIBLE_EDGE_TOLERANCE_PX &&
    rect.left < viewport.right - VISIBLE_EDGE_TOLERANCE_PX
  );
}
