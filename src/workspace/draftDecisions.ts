import { exportSnapshotKey } from "../editor/export/exportStatus";
import type { PdfEditorStoreApi } from "../editor/store/store";
import {
  filterExistingCollapsedCalloutIds,
  filterExistingCollapsedNoteIds,
} from "../editor/overlays/notePresentation";
import type { DocumentModel } from "../pdf/model/types";
import { draftIdForPayload } from "../storage/draftIdentity";
import { observedDraftVersion, rememberDraftVersion } from "../storage/draftVersions";
import type { resolvePdfDraft } from "./intake/pdfRecovery";
import { restoredDraftModel } from "./intake/recovery";
import type { PendingRestore, RestoredDraftNotice, WorkspaceRuntimeTab } from "./types";
import type { WorkspaceStore } from "./workspaceStore";

/**
 * What the reader decides about a saved draft of the PDF on screen.
 *
 * Drafts restore silently on open. Choosing "open the original" sets the draft
 * aside (deferred) and suspends autosave, so the clean baseline cannot delete
 * the draft it is protecting; the first edit after that raises the conflict
 * (pending), which the reader restores, discards or dismisses. Each decision
 * updates the live session and the tab record together.
 */
export type DraftDecisionPorts = {
  store: WorkspaceStore;
  editor: () => PdfEditorStoreApi;
  resolve: typeof resolvePdfDraft;
};

function updateActiveTab(
  store: WorkspaceStore,
  update: (tab: WorkspaceRuntimeTab) => WorkspaceRuntimeTab,
): void {
  const { activeTabId } = store.getState();
  if (activeTabId) store.getState().updateTab(activeTabId, update);
}

/** Collapsed notes and callouts that still exist in `overlays`. */
function keepCollapsedFor(
  editor: PdfEditorStoreApi,
  overlays: DocumentModel["overlays"],
): void {
  const state = editor.getState();
  state.setCollapsedNoteIds(filterExistingCollapsedNoteIds(state.collapsedNoteIds, overlays));
  state.setCollapsedCalloutIds(
    filterExistingCollapsedCalloutIds(state.collapsedCalloutIds, overlays),
  );
}

function clearDraftNotices(store: WorkspaceStore): void {
  store.getState().setSession({ pendingRestore: null, deferredDraft: null, restoredDraft: null });
  updateActiveTab(store, (tab) => ({
    ...tab,
    draftRestore: undefined,
    restoredDraft: undefined,
  }));
}

export type DraftPromptAction = "dismiss" | "review" | "restore" | "discard";

function present({ store, draft }: { store: WorkspaceStore; draft: PendingRestore }) {
  store.getState().setSession({ pendingRestore: draft, deferredDraft: null });
  updateActiveTab(store, (tab) => ({
    ...tab,
    draftRestore: { mode: "pending", draft },
  }));
}

/**
 * Bind the action to the exact choice on screen. A status button can recall
 * an untouched draft but can never approve a prompt or replace local edits.
 */
export async function decideDraft({
  store, editor, resolve, draft, action,
}: DraftDecisionPorts & {
  draft: PendingRestore;
  action: DraftPromptAction | "recall";
}): Promise<void> {
  const { activeTabId, session } = store.getState();
  const recall = action === "recall";
  if (draft !== (recall ? session.deferredDraft : session.pendingRestore)) return;
  if (draft.phase === "checking") return;
  const target = editor();
  const { model, opened, undoStack, redoStack, completedLiveOperationIds } = target.getState();
  const sourceId = opened && draftIdForPayload(draft.hash, opened);
  if (action === "dismiss") {
    if (draft.phase === "missing") {
      if (opened) rememberDraftVersion({ doc: opened.doc, version: null });
      clearDraftNotices(store);
      return;
    }
    store.getState().setSession({ deferredDraft: draft, pendingRestore: null });
    updateActiveTab(store, (tab) => ({
      ...tab,
      draftRestore: { mode: "deferred", draft },
    }));
    return;
  }
  if (action === "review") {
    if (draft.phase === "failed" || draft.phase === "changed") {
      present({ store, draft: { ...draft, phase: "ready" } });
    }
    return;
  }
  if (recall && (draft.phase !== "ready" || undoStack.length || redoStack.length)) {
    present({ store, draft });
    return;
  }
  if (draft.phase !== "ready") return;
  // Keep the tab's stable choice for a switch or suspension. Only the live
  // dialog is busy, and only that dialog may receive the asynchronous result.
  const checking = { ...draft, phase: "checking" } satisfies PendingRestore;
  store.getState().setSession({ pendingRestore: checking, deferredDraft: null });
  const decision = recall ? "restore" : action;
  const result = await resolve({
    action: decision,
    draft,
    sourcePages: opened?.sourcePages ?? model.pages,
    completedLiveOperationIds: [...completedLiveOperationIds],
  }).catch(() => ({ kind: "failed" } satisfies { kind: "failed" }));
  const current = store.getState();
  if (
    current.activeTabId !== activeTabId ||
    current.session.pendingRestore !== checking ||
    editor() !== target ||
    target.getState().opened?.doc !== opened?.doc
  ) return;
  if (result.kind === "failed" || result.kind === "changed") {
    const saved = result.kind === "changed" ? result.draft : draft;
    present({ store, draft: { ...saved, phase: result.kind } });
    return;
  }
  if (decision === "restore") {
    if (result.kind === "missing" || target.getState().model !== model) {
      present({ store, draft: result.kind === "missing" ? { ...draft, phase: "missing" } : draft });
      return;
    }
    target.getState().commitRestoredDraft(
      restoredDraftModel(draft),
      draft.draftHistory,
      draft.completedLiveOperationIds,
    );
  }
  keepCollapsedFor(target, target.getState().model.overlays);
  if (opened && sourceId) {
    const version = decision === "restore" && sourceId === draft.draftId ? draft.review.version : null;
    rememberDraftVersion({ doc: opened.doc, version });
  }
  clearDraftNotices(store);
}

/**
 * "Open the original": back to the as-opened document, with the draft set
 * aside rather than deleted. Only while nothing was edited since the restore.
 */
export function openOriginal({
  store, editor, notice,
}: Pick<DraftDecisionPorts, "store" | "editor"> & { notice: RestoredDraftNotice }): void {
  if (store.getState().session.restoredDraft !== notice) return;
  const target = editor();
  const { model, opened } = target.getState();
  if (model !== notice.committedModel) return;
  const { draft: saved, originalModel } = notice;
  // Automatic restore may already have saved this same document with
  // updated Undo history. Only its own successful save can advance consent.
  const observed = opened && draftIdForPayload(saved.hash, opened) === saved.draftId
    ? observedDraftVersion(opened)
    : null;
  const draft = observed && observed.revision !== saved.review.version?.revision
    ? { ...saved, review: { version: observed, logKey: null } }
    : saved;
  target.getState().restoreBaselineModel(originalModel);
  keepCollapsedFor(target, originalModel.overlays);
  // After a suspended tab returns the original has fresh page IDs, while
  // the draft kept its own. The original is still the clean baseline.
  const exportBaselineSnapshot = exportSnapshotKey(originalModel);
  store.getState().setSession({ restoredDraft: null, deferredDraft: draft, exportBaselineSnapshot });
  updateActiveTab(store, (tab) => ({
    ...tab,
    exportBaselineSnapshot,
    restoredDraft: undefined,
    draftRestore: { mode: "deferred", draft },
  }));
}

/** The first edit while a draft is set aside asks about it before any save. */
export function raiseDeferredDraft(store: WorkspaceStore, draft: PendingRestore): void {
  if (store.getState().session.deferredDraft === draft) present({ store, draft });
}
