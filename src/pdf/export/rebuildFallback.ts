// Which original-text edits a rebuild draws over the source instead of
// installing, and the bookkeeping that records it on their outcomes. An edit
// lands here when a content-stream writer refused it: the single-frame
// writers, a linked-frame flow, or the semantic gate (on its first pass or in
// a retry that singled the edit out, `forced`).
import type { PDFPage } from "pdf-lib";
import { pageOrigin } from "../model/pageSpace";
import type { ContentTextOverlay, DocumentModel, Overlay, PageModel, PdfRect } from "../model/types";
import type { ContentTextOutcome } from "./contentText/outcomes";
import { drawContentTextFallback } from "./contentTextFallback";
import { addFallbackFonts, type FontSet } from "./exportFonts";
import type { ExportOptions } from "./exportPdf";
import { retypesetAffectedBoxes } from "./sourceAnnotationAnchors";
import type { TextDrawLoss } from "./textDraw";

export type ForcedRefusals = ReadonlyMap<string, ContentTextOutcome>;

const isContentText = (o: Overlay): o is ContentTextOverlay => o.type === "contentText";
const overlaps = (a: PdfRect, b: PdfRect) =>
  Math.max(a.x, b.x) < Math.min(a.x + a.w, b.x + b.w) && Math.max(a.y, b.y) < Math.min(a.y + a.h, b.y + b.h);

/** `structured`: the source has a structure tree, whose references the glyph
 * removal could orphan, so its edits are covered and drawn but not excised. */
export function createContentTextFallback(
  outcomes: ContentTextOutcome[],
  forced: ForcedRefusals,
  refusedFlows: ReadonlySet<string>,
  structured: boolean,
) {
  const queued: ContentTextOverlay[] = [];
  const pages: { pageIndex: number; page: PageModel; onPage: readonly Overlay[]; drawn: readonly ContentTextOverlay[] }[] = [];
  return {
    /** Edits on this page no writer may see: semantic retries and refused
     * linked frames (a refused chain never reaches a single-frame writer). */
    bypass(onPage: readonly Overlay[], pageIndex: number): ContentTextOverlay[] {
      const bypassed = onPage.filter(isContentText).filter(o => forced.has(o.id) || refusedFlows.has(o.id));
      for (const o of bypassed) {
        const outcome = forced.get(o.id);
        if (outcome) outcomes.push({ ...outcome, pageIndex });
      }
      return bypassed;
    },
    /** Refused edits left among a page's overlays after the writers ran. */
    queue(edits: readonly Overlay[], pageIndex: number, page: PageModel, onPage: readonly Overlay[]): ContentTextOverlay[] {
      const drawn = edits.filter(isContentText);
      queued.push(...drawn);
      if (drawn.length) pages.push({ pageIndex, page, onPage, drawn });
      return drawn;
    },
    loadFonts(fonts: FontSet, options: ExportOptions) {
      return queued.length ? addFallbackFonts(fonts, queued, options) : undefined;
    },
    draw(page: PDFPage, edits: readonly ContentTextOverlay[], fonts: FontSet, pageIndex: number): TextDrawLoss {
      const reason = (id: string) => outcomes.find(o => o.overlayId === id && o.pageIndex === pageIndex)?.reason;
      // A semantic refusal means removing these glyphs breaks what they mark.
      const excise = (edit: ContentTextOverlay) => !structured && reason(edit.id) !== "semantic-dependency";
      const { loss, excised } = drawContentTextFallback(page, edits, fonts, excise);
      for (const outcome of outcomes) {
        const drawn = outcome.pageIndex === pageIndex ? excised.get(outcome.overlayId) : undefined;
        if (drawn !== undefined) outcome.fallback = { excised: drawn };
      }
      return loss;
    },
    get drawn() {
      return queued.length > 0;
    },
    /** Installed edits that moved source text under an edit drawn over: the
     * drawing would cover or excise the moved text, so they must be drawn
     * over too (the rebuild retries with them forced). */
    clashes(model: DocumentModel): string[] {
      const ids = new Set<string>();
      for (const { pageIndex, page, onPage, drawn } of pages) {
        const covers = drawn.flatMap(o => o.coverRects);
        const origin = pageOrigin(page);
        for (const outcome of outcomes) {
          if (outcome.pageIndex !== pageIndex || outcome.mode === "unsupported") continue;
          const edit = onPage.find(o => o.id === outcome.overlayId);
          const frames = outcome.flow ? model.flowChains?.find(c => c.id === outcome.flow!.chainId)?.frames ?? [] : [];
          const moved: PdfRect[] = [
            ...(edit && isContentText(edit) ? edit.coverRects : []),
            ...(outcome.retypeset ? retypesetAffectedBoxes(outcome.retypeset) : []),
            ...(outcome.reflow ? [outcome.reflow.region.box, ...(outcome.reflow.region.mask ?? [])] : []),
            ...frames.filter(f => f.pageId === page.id).map(f => ({ ...f.rect, x: f.rect.x + origin.x, y: f.rect.y + origin.y })),
          ];
          if (moved.some(box => covers.some(cover => overlaps(box, cover)))) ids.add(outcome.overlayId);
        }
      }
      return [...ids];
    },
  };
}

/** Rebuild until no installed edit moves text under an edit drawn over. Each
 * round forces at least one more edit to the fallback, so it terminates. */
export async function settleFallbackClashes<T extends { fallbackClashes?: string[] }>(
  rebuild: (forced: ForcedRefusals) => Promise<T>,
): Promise<T> {
  const forced = new Map<string, ContentTextOutcome>();
  for (;;) {
    const result = await rebuild(forced);
    const fresh = result.fallbackClashes?.filter(id => !forced.has(id)) ?? [];
    if (!fresh.length) return result;
    for (const id of fresh) {
      forced.set(id, { overlayId: id, mode: "unsupported", reason: "shared-text-object", detail: "its rewrite moves text under an edit drawn over the source" });
    }
  }
}
