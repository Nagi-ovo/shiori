import { sourceForPayload, sourceKey, type DocumentSource } from "../documents/types";
import type { WorkspacePdfViewState } from "../storage/workspace";
import type { RecentEntry } from "./recentDocs";

/** A filename alone cannot identify a reader's place. */
export function pdfPositionKey(source: DocumentSource): string | undefined {
  switch (source.type) {
    case "ephemeral": return undefined;
    case "path": return source.path;
    case "cache":
    case "webFileHandle": return source.id;
  }
}

/** A workspace restore includes page zero. Reauthorization with a new
 * handle carries the old position. For the same file the live value can
 * be newer than the Home row, even within a single tab transition. */
export function initialPdfPageIndex({
  view,
  source,
  previous,
  readPage,
}: {
  view?: Pick<WorkspacePdfViewState, "pageIndex">;
  source: DocumentSource;
  previous?: Pick<RecentEntry, "path" | "webFileHandleId" | "cacheId" | "lastViewedPageIndex">;
  readPage: (key: string) => number | undefined;
}): number | undefined {
  if (view) return view.pageIndex;
  if (previous?.lastViewedPageIndex !== undefined &&
      sourceKey(sourceForPayload(previous)) !== sourceKey(source)) {
    return previous.lastViewedPageIndex;
  }
  const key = pdfPositionKey(source);
  return (key ? readPage(key) : undefined) ?? previous?.lastViewedPageIndex;
}
