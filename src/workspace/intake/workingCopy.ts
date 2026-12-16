import {
  isTextDocumentKind,
  sourceForPayload,
  type LoadedDocumentPayload,
} from "../../documents/types";
import type { RecentEntry } from "../../editor/recentDocs";
import { sha256Hex } from "../../storage/hash";
import type { IntakePorts, TextOpenOptions } from "./types";

type OpenedContent = {
  payload: LoadedDocumentPayload;
  hash: string;
  textDirty?: boolean;
  sourceHash?: string;
  publishedTextCopyId?: string;
};

// Verify the association with these exact bytes before trusting any saved
// state. Older copies lack a marker. As with a legacy session restore, offer
// Save and require confirmation if we cannot verify the original.
function savedState({ recent, hash }: { recent?: RecentEntry; hash: string }) {
  if (recent?.hash !== hash || recent.textDirty === undefined) {
    return { textDirty: true, sourceHash: undefined };
  }
  return { textDirty: recent.textDirty, sourceHash: recent.sourceHash };
}

/**
 * Choose the bytes to show and the version against which Save must check.
 * An open can supply a restored tab, the selected local version, or a fresh
 * read of the original. Only the last can establish a new disk baseline.
 */
export async function resolveWorkingCopy({
  payload,
  options,
  ports,
}: {
  payload: LoadedDocumentPayload;
  options: Pick<TextOpenOptions, "tabId" | "workingCopyCacheId">;
  ports: Pick<IntakePorts, "store" | "sources" | "recents" | "ui">;
}): Promise<OpenedContent> {
  const hash = await sha256Hex(payload.bytes);
  if (!isTextDocumentKind(payload.kind)) return { payload, hash };
  if (options.workingCopyCacheId) {
    const tab = ports.store.getState().tabs.find((candidate) =>
      candidate.id === options.tabId &&
      candidate.workingCopyCacheId === options.workingCopyCacheId,
    );
    return {
      payload, hash, textDirty: tab?.textDirty ?? true, sourceHash: tab?.sourceHash,
      publishedTextCopyId: tab?.publishedTextCopyId,
    };
  }

  const source = sourceForPayload(payload);
  if (source.type === "ephemeral") return { payload, hash };
  if (source.type === "cache") {
    // A dropped file and an edited copy both live in the cache. Only an
    // exact match can carry an unsaved edit across close and reopen. It
    // never supplies a file handle or an overwrite baseline.
    const dirty = ports.recents.list().some((entry) =>
      !entry.path && !entry.webFileHandleId && entry.cacheId === source.id &&
      entry.kind === payload.kind && entry.hash === hash && entry.textDirty === true,
    );
    return dirty ? { payload, hash, textDirty: true } : { payload, hash };
  }
  const recent = ports.recents.list().find((entry) =>
    entry.kind === payload.kind && entry.cacheId &&
    (source.type === "path" ? entry.path === source.path : entry.webFileHandleId === source.id) &&
    (!payload.cacheId || entry.cacheId === payload.cacheId),
  );
  if (payload.cacheId) {
    return { payload, hash, ...savedState({ recent, hash }) };
  }

  const original = { payload, hash, sourceHash: hash };
  if (!recent?.cacheId) return original;
  const copy = await ports.sources.get(recent.cacheId);
  if (copy?.kind !== payload.kind) {
    // The optional recovery copy failed, but the file itself opened.
    ports.recents.forget(recent);
    ports.ui.reportWorkingCopyMissing(payload.name);
    return original;
  }

  const copyHash = await sha256Hex(copy.bytes);
  if (copyHash === hash) return original;
  const state = savedState({ recent, hash: copyHash });
  // Save As clears the marker without updating the original. Only a copy
  // known to be in sync can safely give way to a newer file on disk.
  if (!state.textDirty && state.sourceHash === copyHash) return original;
  return {
    payload: { ...payload, size: copy.size, bytes: copy.bytes, cacheId: copy.id },
    hash: copyHash,
    ...state,
  };
}
