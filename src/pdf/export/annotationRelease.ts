import { PDFDict, PDFRef } from "pdf-lib";
import type { PDFDocument } from "pdf-lib";
import type { ExportMode } from "./exportPdf";
import type { Overlay } from "../model/types";
import { isReplaceableAnnotation } from "./annotations";
import { overlayIdOf, removedAnnotation, threadReplyKey } from "./keptAnnotationLinks";
import { observeAnnotationRemoval } from "./structureProjection";

type ObjectSet = { has(dict: PDFDict): boolean };

/**
 * Narrow the structure-referenced annotations the strip keeps in place.
 * Retention exists so a live annotation keeps its object, OBJR and ParentTree
 * slot; it holds only while the overlay is still in the model and the export
 * keeps annotations live. A deleted overlay, or any flatten, releases the
 * annotation: the strip removes it and projection drops its OBJR (`removedKids`).
 * Call before anything changes the source /Annots.
 */
export function releaseStructureAnnotations(
  source: PDFDocument,
  sourceIndices: readonly number[],
  overlays: readonly Overlay[],
  mode: ExportMode,
  protectedObjects: ObjectSet | undefined,
): { protectedObjects: ObjectSet | undefined; removedKids?: ReadonlySet<PDFDict> } {
  if (!protectedObjects) return { protectedObjects };
  const live = new Set<string>();
  if (mode !== "flatten") {
    for (const o of overlays) {
      live.add(o.id);
      if (o.type === "callout") for (const turn of o.thread ?? []) live.add(threadReplyKey(o.id, turn.id));
    }
  }
  const released = new Set<PDFDict>();
  const pages = source.getPages();
  for (const sourceIndex of new Set(sourceIndices)) {
    const annots = pages[sourceIndex]?.node.Annots();
    for (let i = 0; i < (annots?.size() ?? 0); i++) {
      const ref = annots!.get(i), dict = annots!.lookupMaybe(i, PDFDict);
      if (!(ref instanceof PDFRef) || !dict || !protectedObjects.has(dict) || !isReplaceableAnnotation(dict)) continue;
      const turn = removedAnnotation(dict, sourceIndex).threadKey;
      if (!live.has(overlayIdOf(sourceIndex, ref)) && !(turn && live.has(turn))) released.add(dict);
    }
  }
  if (!released.size) return { protectedObjects };
  return {
    protectedObjects: { has: dict => protectedObjects.has(dict) && !released.has(dict) },
    removedKids: observeAnnotationRemoval(source, released) ?? new Set(),
  };
}
