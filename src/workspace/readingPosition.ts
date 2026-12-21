import { sourceForPayload, sourceKey } from "../documents/types";
import { pdfPositionKey } from "../editor/openViewState";
import { updateRecentLastPage } from "../editor/recentDocs";
import { useAppStore, type PdfEditorStoreApi } from "../editor/store/store";
import type { WorkspacePdfViewState } from "../storage/workspace";
import { pdfViewFromStore } from "./pdfView";
import type { WorkspaceStore } from "./workspaceStore";

/**
 * Watch one reader without making App render on scroll or zoom. Capture
 * the view while this editor is still on screen. A later flush may run
 * after a switch, a source replacement or even removal of the tab.
 */
export function trackReadingPosition({
  workspace,
  editor,
}: {
  workspace: WorkspaceStore;
  editor: PdfEditorStoreApi;
}) {
  const { tabs, activeTabId } = workspace.getState();
  const tab = tabs.find((candidate) => candidate.id === activeTabId);
  const opened = editor.getState().opened;
  if (!opened || tab?.kind !== "pdf" || tab.status !== "loaded") return;

  // A merged document gets its new cache id from the tab. An editor still
  // showing another file during a switch cannot speak for this tab.
  const { doc } = opened;
  const origin = sourceKey(sourceForPayload(opened));
  const key = sourceKey(tab.source);
  if (origin && origin !== key) return;
  const { source, id } = tab;
  const recent = pdfPositionKey(source);
  let lastPage = pdfViewFromStore(editor).pageIndex;
  let pending: WorkspacePdfViewState | undefined;
  let timer: number | undefined;

  function flush() {
    window.clearTimeout(timer);
    timer = undefined;
    const view = pending;
    pending = undefined;
    if (!view) return;
    const state = workspace.getState();
    const current = state.tabs.find((candidate) => candidate.id === id);
    if (current && (current.kind !== "pdf" || sourceKey(current.source) !== key)) return;
    // Only an actual page turn should supersede another window's position.
    // Closing a tab can still update an existing recent, never recreate it.
    if (recent && view.pageIndex !== lastPage) {
      updateRecentLastPage(recent, view.pageIndex);
      lastPage = view.pageIndex;
    }
    if (state.activeTabId !== id || current?.status !== "loaded") return;
    state.updateTab(id, (entry) => ({
      ...entry,
      pdfView: view,
      hash: state.session.activeHash ?? entry.hash,
      updatedAt: Date.now(),
    }));
  }

  function schedule() {
    const state = editor.getState();
    if (state.opened?.doc !== doc || workspace.getState().activeTabId !== id) return;
    const view = pdfViewFromStore(editor);
    if (state.model.pages[view.pageIndex]?.id !== state.activePageId) return;
    pending = view;
    window.clearTimeout(timer);
    timer = window.setTimeout(flush, 250);
  }

  const stopEditor = editor.subscribe((next, prev) => {
    if (
      next.activePageId !== prev.activePageId || next.model.pages !== prev.model.pages ||
      next.scale !== prev.scale || next.fitMode !== prev.fitMode ||
      next.showThumbs !== prev.showThumbs || next.readerMode !== prev.readerMode ||
      next.collapsedNoteIds !== prev.collapsedNoteIds ||
      next.collapsedCalloutIds !== prev.collapsedCalloutIds
    ) schedule();
  });
  const stopRail = useAppStore.subscribe((next, prev) => {
    if (next.showRail !== prev.showRail || next.railTab !== prev.railTab) schedule();
  });
  return {
    flush,
    stop() {
      stopEditor();
      stopRail();
      flush();
    },
  };
}
