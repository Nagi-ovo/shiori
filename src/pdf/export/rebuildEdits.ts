// What a rebuild changes, for the permission check, and which document
// files it keeps.
import type { Overlay } from "../model/types";
import type { PdfEditKind } from "../security/permissions";
import type { DocumentFilesPolicy, ExportMode } from "./exportPdf";

const isSourceEdit = (o: Overlay) => o.type === "contentText" || o.type === "sourceImageEdit";
/** What a rebuild changes, in the terms of src/pdf/security/permissions.ts. */
export function editsOf(change: {
  mode: ExportMode;
  overlays: Overlay[];
  pagesUnchanged: boolean;
  changedAnnotations: boolean;
  removedDocumentFiles: boolean;
}): Set<PdfEditKind> {
  const edits = new Set<PdfEditKind>();
  if (!change.pagesUnchanged) edits.add("pages");
  if (change.changedAnnotations) edits.add("annotations");
  if (change.removedDocumentFiles) edits.add("content");
  if (change.mode === "flatten" && change.overlays.length > 0) edits.add("content");
  if (change.mode === "annotations") {
    for (const overlay of change.overlays) {
      // Placed images and edits to source content write to the page streams;
      // everything else is written as an annotation.
      edits.add(
        overlay.type === "image" || isSourceEdit(overlay)
          ? "content"
          : "annotations",
      );
    }
  }
  return edits;
}

export function resolveDocumentFilesPolicy(
  policy: DocumentFilesPolicy | undefined,
  pagesUnchanged: boolean,
): "preserve" | "omit" {
  if (policy === "preserve" || policy === "omit") return policy;
  return pagesUnchanged ? "preserve" : "omit";
}
