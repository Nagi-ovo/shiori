import type {
  DocumentSource,
  LoadedDocumentPayload,
} from "../documents/types";
import type { WorkspaceTabMeta } from "../storage/workspace";
import type { WorkspaceRuntimeTab } from "./types";
import type { WorkspaceStore } from "./workspaceStore";

export function textReopenCacheId(
  tab: Pick<WorkspaceTabMeta, "source" | "workingCopyCacheId">,
): string | undefined {
  return (
    tab.workingCopyCacheId ??
    (tab.source.type === "cache" ? tab.source.id : undefined)
  );
}

/**
 * Publish an open text tab on Home. A path or handle stays the write-back
 * target. For an upload, the published copy is now the source that the
 * next edit should replace. Advance it only once the index can reopen it.
 */
export function publishTextRecent({
  store,
  tab,
  record,
}: {
  store: WorkspaceStore;
  tab: WorkspaceRuntimeTab;
  record: (tab: WorkspaceRuntimeTab) => boolean;
}): boolean {
  if (!record(tab)) return false;
  const { workingCopyCacheId, source } = tab;
  if (workingCopyCacheId && (source.type === "path" || source.type === "webFileHandle") &&
      tab.publishedTextCopyId !== workingCopyCacheId) {
    store.getState().updateTab(tab.id, (current) =>
      current.workingCopyCacheId === workingCopyCacheId
        ? { ...current, publishedTextCopyId: workingCopyCacheId }
        : current,
    );
  }
  if (workingCopyCacheId && source.type === "cache" && source.id !== workingCopyCacheId) {
    store.getState().updateTab(tab.id, (current) =>
      current.source.type === "cache" && current.source.id === source.id &&
      current.workingCopyCacheId === workingCopyCacheId
        ? { ...current, source: { type: "cache", id: workingCopyCacheId } }
        : current,
    );
  }
  return true;
}

export function documentSourcePayloadFields(
  source: DocumentSource,
): Pick<LoadedDocumentPayload, "path" | "webFileHandleId" | "cacheId"> {
  if (source.type === "path") return { path: source.path };
  if (source.type === "webFileHandle") return { webFileHandleId: source.id };
  if (source.type === "cache") return { cacheId: source.id };
  return {};
}

/**
 * Only anonymous sources dedupe by content: two files at different paths with
 * the same bytes are still two documents to the reader.
 */
export function canDedupeByContent(source: DocumentSource): boolean {
  return source.type === "cache" || source.type === "ephemeral";
}
