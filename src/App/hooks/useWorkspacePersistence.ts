import { useEffect, useEffectEvent, useLayoutEffect, useRef } from "react";

import { recentSourceIds } from "../../editor/recentDocs";
import type { PdfEditorStoreApi } from "../../editor/store/store";
import { CAPABILITIES } from "../../platform";
import { draftIdFor } from "../../storage/draftIdentity";
import { canUseWebFileHandles, pruneWebFileHandles } from "../../storage/recentFileHandles";
import {
  protectOpenDrafts,
  republishOpenDrafts,
} from "../../storage/draftProtection";
import {
  cleanupWorkspaceSources,
  saveWorkspaceState,
  type WorkspaceTabMeta,
} from "../../storage/workspace";
import {
  protectWorkspaceSources,
  releaseWorkspaceSource,
  republishWorkspaceSources,
  reservedWorkspaceSourceIds,
  workspaceCacheIdsForTab,
  workspaceSourceMembership,
  workspaceSourcesOfOtherWindows,
} from "../../storage/workspaceSourceReservations";
import { metaFromRuntimeTab } from "../../workspace/appWorkspace";
import { trackReadingPosition } from "../../workspace/readingPosition";
import type { WorkspaceStore } from "../../workspace/workspaceStore";

/** The draft a tab reads and writes: its bytes, from its source (fact 4). */
function draftIdOf(meta: WorkspaceTabMeta): string[] {
  return meta.hash ? [draftIdFor(meta.hash, meta.source)] : [];
}

/**
 * A single owner for the on-screen PDF view and the workspace snapshot.
 * Pagehide can precede both debounces and even the next React render.
 */
export function useWorkspacePersistence({
  workspace: useWorkspace,
  editor: useEditor,
  onSaveError,
}: {
  workspace: WorkspaceStore;
  editor: PdfEditorStoreApi;
  onSaveError?: () => void;
}): void {
  const reader = useRef<ReturnType<typeof trackReadingPosition>>(undefined);
  const activeId = useWorkspace((state) => state.activeTabId);
  const source = useWorkspace((state) => state.tabs.find(
    (tab) => tab.id === state.activeTabId && tab.kind === "pdf" && tab.status === "loaded",
  )?.source);
  const doc = useEditor((state) => state.opened?.doc);
  const reportFailure = useEffectEvent(() => onSaveError?.());

  useLayoutEffect(() => {
    if (!activeId || !source || !doc) return;
    const position = trackReadingPosition({ workspace: useWorkspace, editor: useEditor });
    reader.current = position;
    return () => {
      reader.current = undefined;
      position?.stop();
    };
  }, [useWorkspace, useEditor, activeId, source, doc]);

  useEffect(() => {
    let timer: number | undefined;
    let reported = false;
    const save = () => {
      window.clearTimeout(timer);
      timer = undefined;
      const { tabs, activeTabId, folderPaths } = useWorkspace.getState();
      const saved = saveWorkspaceState({
        version: 1,
        activeTabId,
        tabs: tabs.map(metaFromRuntimeTab),
        ...(folderPaths.length > 0 ? { folderPaths } : {}),
      });
      if (!saved && !reported) reportFailure();
      reported = !saved;
    };
    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(save, 250);
    };
    const flush = () => {
      reader.current?.flush();
      save();
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flush();
    };
    const unsubscribe = useWorkspace.subscribe((next, prev) => {
      if (next.tabs !== prev.tabs || next.activeTabId !== prev.activeTabId ||
          next.folderPaths !== prev.folderPaths) schedule();
    });
    schedule();
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      unsubscribe();
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onVisibility);
      flush();
    };
  }, [useWorkspace]);

  useWorkspaceProtection(useWorkspace);
}

// Switching the editor must not interrupt protection or restart a sweep.
// Publish only changes in membership, even if another tab's view is saved.
function useWorkspaceProtection(useWorkspace: WorkspaceStore): void {
  const openDraftKey = useWorkspace((state) =>
    state.tabs.flatMap(draftIdOf).sort().join("\0"),
  );
  const sourceMembership = useWorkspace((state) => workspaceSourceMembership(state.tabs));
  useLayoutEffect(
    () => protectOpenDrafts(() => useWorkspace.getState().tabs.flatMap(draftIdOf)),
    [useWorkspace],
  );
  useLayoutEffect(() => republishOpenDrafts(), [openDraftKey]);
  useLayoutEffect(
    () => protectWorkspaceSources(() => useWorkspace.getState().tabs),
    [useWorkspace],
  );
  useLayoutEffect(() => republishWorkspaceSources(), [sourceMembership]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (CAPABILITIES.webFileHandles && canUseWebFileHandles()) void pruneWebFileHandles();
      const recent = recentSourceIds("cacheId");
      if (!recent) return;
      const currentTabs = useWorkspace.getState().tabs;
      const protectedCacheIds = new Set([
        ...currentTabs.flatMap(workspaceCacheIdsForTab),
        ...recent,
      ]);
      // A still-opening document's row is protected by its reservation until
      // a tab or recent references it; from then on those protect it.
      for (const id of reservedWorkspaceSourceIds()) {
        if (protectedCacheIds.has(id)) releaseWorkspaceSource(id);
        else protectedCacheIds.add(id);
      }
      // Another window may reserve a row while the sweep runs: ask again.
      void cleanupWorkspaceSources({
        has: (id) =>
          protectedCacheIds.has(id) ||
          reservedWorkspaceSourceIds().includes(id) ||
          workspaceSourcesOfOtherWindows().includes(id),
      });
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [sourceMembership, useWorkspace]);
}
