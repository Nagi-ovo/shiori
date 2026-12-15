import { nanoid } from "nanoid";
import type { LoadedDocumentPayload } from "../documents/types";
import { recentCacheIds } from "../editor/recentDocs";
import { createSerialQueue } from "../shared/serialQueue";
import { repairRuntimeSessions } from "../storage/runtimeSessions";
import {
  putWorkspaceSource,
  removeWorkspaceSource,
  saveWorkspaceState,
  type ProtectedSourceIds,
} from "../storage/workspace";
import {
  releaseWorkspaceSource,
  reserveWorkspaceSource,
  reservedWorkspaceSourceIds,
  workspaceSourcesOfOtherWindows,
} from "../storage/workspaceSourceReservations";
import { metaFromRuntimeTab, workspaceStore } from "../workspace/appWorkspace";
import { workspaceCacheIdsForTab } from "../workspace/tabSources";
import type { WorkspaceRuntimeTab } from "../workspace/types";

/** Saves the workspace record now; false means it did not persist. */
export function persistWorkspaceMetadataNow(): boolean {
  const { activeTabId, tabs, folderPaths } = workspaceStore().getState();
  return saveWorkspaceState({
    version: 1,
    activeTabId,
    tabs: tabs.map(metaFromRuntimeTab),
    ...(folderPaths.length > 0 ? { folderPaths: [...folderPaths] } : {}),
  });
}

// Closing a tab and making room for a write must honor the same owners.
// Check each time. A second window may have opened the file in the meantime.
function isSourceInUse({
  cacheId,
  tabs = workspaceStore().getState().tabs,
}: {
  cacheId: string;
  tabs?: readonly WorkspaceRuntimeTab[];
}): boolean {
  if (tabs.some((tab) => workspaceCacheIdsForTab(tab).includes(cacheId))) return true;
  if (reservedWorkspaceSourceIds().includes(cacheId)) return true;
  if (workspaceSourcesOfOtherWindows().includes(cacheId)) return true;
  const recent = recentCacheIds();
  return !recent || recent.has(cacheId);
}

// The merge abandon path waits for the IndexedDB deletion to finish.
export function removeWorkspaceSourceIfUnreferenced(
  cacheId: string,
  tabsSnapshot?: readonly WorkspaceRuntimeTab[],
): Promise<void> {
  releaseWorkspaceSource(cacheId);
  if (isSourceInUse({ cacheId, tabs: tabsSnapshot })) return Promise.resolve();
  return removeWorkspaceSource(cacheId);
}

const enqueueSourceWrite = createSerialQueue();

const liveProtectedWorkspaceCacheIds: ProtectedSourceIds = {
  has: (cacheId) => isSourceInUse({ cacheId }),
};

/**
 * Writes a cache row nothing references yet. It is reserved before the write
 * so the orphan sweep and quota eviction leave it alone until a tab or recent
 * owns it or its writer gives it up (removeWorkspaceSourceIfUnreferenced).
 * Writes in this window run one at a time; every deletion re-reads the
 * protected rows, as another window may reserve and write one meanwhile.
 */
export function putReservedWorkspaceSource(
  source: Parameters<typeof putWorkspaceSource>[0],
): Promise<string> {
  const id = source.id ?? nanoid();
  reserveWorkspaceSource(id);
  return enqueueSourceWrite(async () => {
    try {
      return await putWorkspaceSource({ ...source, id }, liveProtectedWorkspaceCacheIds);
    } catch (error) {
      releaseWorkspaceSource(id);
      throw error;
    }
  });
}

/**
 * Gives a document with no origin (a drop, a paste) a cache copy to reopen
 * from. Reserved, because the open parses (or waits on a password) before any
 * tab references the row.
 */
export async function ensureWorkspaceSource(
  payload: LoadedDocumentPayload,
): Promise<LoadedDocumentPayload> {
  if (payload.path || payload.webFileHandleId || payload.cacheId) {
    return payload;
  }
  const cacheId = await putReservedWorkspaceSource({
    kind: payload.kind,
    name: payload.name,
    size: payload.size,
    bytes: payload.bytes,
  });
  return { ...payload, cacheId };
}

let runtimeRepair: Promise<void> | null = null;

/**
 * Startup repair of suspended PDF sessions, run once: recounts references
 * and removes orphan rows. Cold restores wait on it.
 */
export function ensureRuntimeStorageRepaired(): Promise<void> {
  runtimeRepair ??= repairRuntimeSessions(
    new Set(workspaceStore().getState().tabs.map((tab) => tab.id)),
  ).catch((error) => {
    console.warn("Failed to repair suspended PDF runtime storage", error);
  });
  return runtimeRepair;
}
