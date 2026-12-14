import { rotatedSize } from "../../pdf/geometry/coords";
import type { PageModel } from "../../pdf/model/types";
import {
  searchOffsetFromDisplayRects,
  searchViewportForElement,
  shouldScrollToSearchRects,
} from "../search/navigation";
import type { PdfEditorStoreApi, Store } from "../store/store";
import { clientRectsToDisplayRects, type DisplayRect } from "../textSelection/highlightRects";
import { glyphRangeRects, type MarkupTextGeometry } from "../textSelection/markupSelection";
import { semanticRangeToUnitOffsets, semanticUnitsToSearchIndex } from "../textSelection/semanticText";
import { rangeForSemanticUnit, type SemanticCopyLayerModel } from "./textHighlightGeometry";

/** The virtual page can mount after a jump to its page number. Only the
 * outstanding request gets to refine that jump when its line is ready. */
export function revealSearchLine({
  editorStore, match, pageIndex, displayRects, root, rootRect,
}: {
  editorStore: PdfEditorStoreApi;
  match: NonNullable<Store["searchMatchHighlight"]>;
  pageIndex: number;
  displayRects: DisplayRect[];
  root: HTMLElement;
  rootRect: DOMRect;
}) {
  const state = editorStore.getState();
  if (state.pendingSearchReveal !== match) return;
  const offsetY = searchOffsetFromDisplayRects(displayRects);
  if (offsetY === null) return;
  state.cancelSearchReveal();
  if (shouldScrollToSearchRects({
    displayRects,
    pageRect: rootRect,
    viewportRect: searchViewportForElement(root),
  })) {
    state.goToPage(match.pageId, pageIndex, offsetY);
  }
}

export function searchHighlightDisplayRects(
  match: NonNullable<Store["searchMatchHighlight"]>,
  layer: SemanticCopyLayerModel,
  geometry: MarkupTextGeometry | null,
  page: PageModel,
  scale: number,
  root: DOMRect,
): DisplayRect[] {
  const byUnit = semanticRangeToUnitOffsets(semanticUnitsToSearchIndex(layer.units), {
    start: match.charStart, end: match.charEnd,
  });
  const cells: DisplayRect[] = [];
  const fallback: DOMRect[] = [];
  for (const [index, offsets] of byUnit) {
    const unit = layer.units[index];
    if (!unit) continue;
    // Only literal text offsets line up with the painted cells. ActualText
    // and relabelled spans still need their whole DOM range.
    const glyphs = unit.kind === "text" && unit.text === unit.rawText
      ? geometry?.glyphs?.[unit.divIndex] : null;
    if (glyphs?.length) {
      const rects = glyphRangeRects(glyphs, offsets.startOffset, offsets.endOffset, page, scale);
      for (const rect of rects) cells.push(rect);
    } else {
      const range = rangeForSemanticUnit(unit, offsets, layer.textDivs);
      if (range) for (const rect of range.getClientRects()) fallback.push(rect);
    }
  }
  const size = rotatedSize(page.widthPt, page.heightPt, page.rotation);
  return cells.concat(clientRectsToDisplayRects(fallback, root, size.width * scale, size.height * scale));
}
