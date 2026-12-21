import { rotatedSize } from "../../../pdf/geometry/coords";
import type { PageModel } from "../../../pdf/model/types";
import type { DisplayRect } from "../../textSelection/highlightRects";
import { measureReaderViewport, mountedPage } from "../../viewport/readerViewport";

const HANDLE_GAP = 12;
// A selection can wrap the in-flow desktop inspector onto another line.
// Only use this clearance at the bottom edge, so ordinary marks keep
// their size and the midpoint the reader saw when pressing Enter.
const INSPECTOR_CLEARANCE = 48;

export type PlacementSize = {
  w: number;
  h: number;
} & (
  | { fit: "fixed" }
  | { fit: "width" | "uniform"; minWidth: number }
  | { fit: "height"; minHeight: number }
);

/** Fit in client pixels first. The mounted page can be scaled by a live
 * zoom preview, so its DOM size and its committed scale can differ. */
export function keyboardPlacement({
  scroller, page, scale, size,
}: {
  scroller: HTMLElement | null;
  page: PageModel;
  scale: number;
  size: PlacementSize;
}): DisplayRect | null {
  if (!scroller?.clientWidth || !scroller.clientHeight) return null;
  const sheet = mountedPage({ root: scroller, pageId: page.id })?.getBoundingClientRect();
  if (!sheet?.width || !sheet.height) return null;

  const view = measureReaderViewport(scroller);
  const column = scroller.closest("[data-shiori-document-column]");
  const panel = column?.querySelector<HTMLElement>("[data-shiori-floating-inspector]");
  if (panel) {
    const box = panel.getBoundingClientRect();
    if (panel.dataset.placement === "top") view.top = Math.max(view.top, box.bottom);
    else view.bottom = Math.min(view.bottom, box.top);
  }
  const left = Math.max(view.left, sheet.left);
  const right = Math.min(view.right, sheet.right);
  const top = Math.max(view.top, sheet.top);
  const bottom = Math.min(view.bottom, sheet.bottom);
  const limit = column?.querySelector("[data-shiori-inspector-flow]")
    ? Math.min(bottom - HANDLE_GAP, view.bottom - INSPECTOR_CLEARANCE)
    : bottom - HANDLE_GAP;
  const width = right - left - 2 * HANDLE_GAP;
  const height = limit - top - HANDLE_GAP;
  if (width <= 0 || height <= 0) return null;

  const display = rotatedSize(page.widthPt, page.heightPt, page.rotation);
  const sx = sheet.width / (display.width * scale);
  const sy = sheet.height / (display.height * scale);
  const cx = (left + right) / 2;
  const cy = (top + bottom) / 2;
  const button = column?.querySelector("[data-shiori-annotate-button]")?.getBoundingClientRect();
  const w = size.w * sx;
  const h = size.h * sy;

  // The phone button only blocks the corner. A centered box can extend
  // either to its left or above it. Transient messages and page numbers
  // must never change the physical size saved in the PDF.
  let horizontal = Math.min(1, width / w);
  let vertical = Math.min(1, height / h);
  if (button) {
    const across = (2 * (button.left - HANDLE_GAP - cx)) / w;
    const above = (2 * (button.top - HANDLE_GAP - cy)) / h;
    if (size.fit === "height") {
      if (across < 1) vertical = Math.min(vertical, above);
    } else if (size.fit === "uniform") {
      horizontal = Math.min(horizontal, Math.max(across, above));
    } else if (above < 1) horizontal = Math.min(horizontal, across);
  }
  if (size.fit === "uniform") horizontal = vertical = Math.min(horizontal, vertical);
  if (size.fit === "height") {
    // A quarter turn puts the editable line along the vertical axis.
    if (horizontal < 1 || (vertical < 1 && h * vertical < size.minHeight)) return null;
  } else {
    if (horizontal < 1 && (size.fit === "fixed" || w * horizontal < size.minWidth)) return null;
    if (size.fit !== "uniform") vertical = 1;
  }
  const fittedWidth = size.w * horizontal;
  const fittedHeight = size.h * vertical;
  if (fittedHeight * sy > height + 0.001) return null;

  return {
    x: (cx - sheet.left) / sx - fittedWidth / 2,
    y: Math.min((cy - sheet.top) / sy - fittedHeight / 2,
      (limit - sheet.top) / sy - fittedHeight),
    w: fittedWidth,
    h: fittedHeight,
  };
}
