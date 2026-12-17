import { nanoid } from "nanoid";
import {
  prepareLiveOverlayRevealBatch,
  prefersReducedLiveOverlayMotion,
} from "../../live/overlayReveal";
import type { DocumentModel, PageModel } from "../../pdf/model/types";
import { cloneHistoryEntry, cloneModel, isOverlayBatchHistoryEntry, mergeModel } from "./modelClone";
import type { HistoryEntry, PdfEditorStoreApi } from "./store";

type SavedDraft = {
  model: DocumentModel;
  history: HistoryEntry[];
  completedLiveOperationIds: Iterable<string>;
};

export type DraftRestoreActions = {
  /** Opening a PDF resumes its timeline without adding an edit. */
  loadSavedDraft: (draft: SavedDraft) => void;
  /** An explicit Restore can be undone back to this session's work. */
  commitRestoredDraft: (
    next: Partial<DocumentModel>,
    history: HistoryEntry[],
    completedLiveOperationIds?: Iterable<string>,
  ) => void;
};

// Appended pages can have a different physical order in the PDF. Undo
// must never expose that order as an earlier step. Compact overlay edits
// do not change pages, so use the oldest full snapshot or the draft.
function canJoinHistory({
  previous, restored, history,
}: {
  previous: DocumentModel;
  restored: DocumentModel;
  history: HistoryEntry[];
}): boolean {
  const anchor = history.find(
    (entry): entry is DocumentModel => !isOverlayBatchHistoryEntry(entry),
  ) ?? restored;
  if (previous.pages.length !== anchor.pages.length) return false;
  return previous.pages.every((page, index) => {
    const other = anchor.pages[index];
    if (!other) return false;
    const blank = page.blank === true || page.sourceIndex < 0;
    const otherBlank = other.blank === true || other.sourceIndex < 0;
    return blank === otherBlank && (blank || page.sourceIndex === other.sourceIndex);
  });
}

export function draftRestoreActions({
  set, activePageIdAfterPageReplacement, animationsEnabled,
}: {
  set: PdfEditorStoreApi["setState"];
  activePageIdAfterPageReplacement: (
    active: string | null, previous: PageModel[], next: PageModel[],
  ) => string | null;
  animationsEnabled: () => boolean;
}): DraftRestoreActions {
  function apply({
    kind, model, history, completedLiveOperationIds,
  }: Omit<SavedDraft, "model"> & (
    | { kind: "open"; model: DocumentModel }
    | { kind: "restore"; model: Partial<DocumentModel> }
  )) {
    set(state => {
      const previous = state.model;
      const restored = mergeModel(previous, model);
      // Older drafts and those over the history budget have no saved
      // timeline. Retain one way back to the original when it is safe.
      const join = (kind === "restore" || history.length === 0) &&
        canJoinHistory({ previous, restored, history });
      const reveal = animationsEnabled() && !prefersReducedLiveOverlayMotion()
        ? prepareLiveOverlayRevealBatch(
            `draft-callouts-${nanoid()}`,
            restored.overlays.filter(overlay => overlay.type === "callout"),
          )
        : null;
      return {
        model: restored,
        activePageId: activePageIdAfterPageReplacement(
          state.activePageId, previous.pages, restored.pages,
        ),
        undoStack: [
          ...(join ? [...state.undoStack, cloneModel(previous)] : []),
          ...history.map(cloneHistoryEntry),
        ].slice(-100),
        redoStack: [],
        liveOverlayReveals: [],
        pendingOverlayReveals: reveal
          ? new Map([...state.pendingOverlayReveals, ...reveal.itemsById])
          : state.pendingOverlayReveals,
        completedLiveOperationIds: new Set(completedLiveOperationIds),
      };
    });
  }

  return {
    loadSavedDraft: draft => apply({ kind: "open", ...draft }),
    commitRestoredDraft: (model, history, completedLiveOperationIds = []) =>
      apply({ kind: "restore", model, history, completedLiveOperationIds }),
  };
}
