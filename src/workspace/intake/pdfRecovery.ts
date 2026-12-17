import type { DocumentSource } from "../../documents/types";
import { exportSnapshotKey } from "../../editor/export/exportStatus";
import {
  filterExistingCollapsedCalloutIds,
  filterExistingCollapsedNoteIds,
} from "../../editor/overlays/notePresentation";
import type { PdfEditorStoreApi } from "../../editor/store/store";
import { LIVE_OPERATION_RECEIPT_MAX } from "../../live/liveReceiptPolicy";
import type { PageModel } from "../../pdf/model/types";
import { draftIdFor, webHandleDraftPrefix } from "../../storage/draftIdentity";
import { captureDraftReview, resolveReviewedDraft } from "../../storage/draftReview";
import { drafts as savedDrafts, type DraftWriteVersion } from "../../storage/drafts";
import {
  rememberDraftLoad, resumeDraftPosition, type DraftPosition,
} from "../../storage/draftVersions";
import { readOperationLog } from "../../storage/operationLog";
import {
  captureSuspendedPdfSnapshot,
  restoreSuspendedPdfSnapshot,
  type SuspendedDraftState,
  type SuspendedPdfSnapshot,
} from "../../storage/runtimeSessions";
import type {
  DraftRestoreDecision,
  PendingRestore,
  RestoredDraftNotice,
  WorkspaceRuntimeTab,
} from "../types";
import { chooseDraftRecovery, restoredDraftModel } from "./recovery";
import type { IntakePorts } from "./types";

/** Persist the decision with the editor, without keeping another saved model in memory. */
export function capturePdfSession({
  editor,
  tab,
}: {
  editor: PdfEditorStoreApi;
  tab: WorkspaceRuntimeTab;
}): SuspendedPdfSnapshot {
  const snapshot = captureSuspendedPdfSnapshot(editor);
  const restored = tab.restoredDraft;
  const draft = tab.draftRestore?.draft ??
    (restored?.committedModel === snapshot.model ? restored.draft : undefined);
  return {
    ...snapshot,
    draftState: draft
      ? {
          kind: tab.draftRestore?.mode ?? "restored",
          sourceId: draftIdFor(draft.hash, tab.source),
          draftId: draft.draftId,
        }
      : { kind: "current" },
  };
}

type ResumeChoice =
  | { kind: "current" }
  | { kind: "restored" | DraftRestoreDecision["mode"]; draft: PendingRestore };

type PdfRecovery = {
  draftVersion: DraftWriteVersion | null;
  completedLiveOperationIds: string[];
} & (
  | { kind: "original" }
  | { kind: "restore"; draft: PendingRestore; position: DraftPosition }
  | { kind: "resume"; snapshot: SuspendedPdfSnapshot; choice: ResumeChoice; position: DraftPosition }
);

type DraftNotices =
  | { restoredDraft: RestoredDraftNotice; draftRestore?: never }
  | { restoredDraft?: never; draftRestore?: DraftRestoreDecision };

// A failed claim can leave a durable source reading a hash-only draft or
// an orphaned web handle in place. Only that source can reuse the reference.
function matchingChoice({
  state,
  sourceId,
  hash,
}: {
  state: SuspendedDraftState | undefined;
  sourceId: string;
  hash: string;
}) {
  if (!state || state.kind === "current" || state.sourceId !== sourceId) return;
  const { draftId } = state;
  if (draftId === sourceId) return state;
  if (sourceId !== hash && (draftId === hash || draftId.startsWith(webHandleDraftPrefix(hash)))) {
    return state;
  }
}

async function readSavedDraft({
  drafts,
  draftId,
  hash,
  fileName,
  pages,
  knownReceipts,
}: {
  drafts: Omit<IntakePorts["drafts"], "claim">;
  draftId: string;
  hash: string;
  fileName: string;
  pages: PageModel[];
  knownReceipts: string[];
}) {
  // Drafts are per source, Live receipts per content. Finish migration of
  // historical receipts before publishing a writable Live context.
  const [row, receipts] = await Promise.all([
    drafts.get(draftId),
    drafts.getLiveOperationReceipts(hash),
  ]);
  const completedLiveOperationIds = [
    ...new Set([
      ...receipts,
      ...knownReceipts,
      ...(row?.completedLiveOperationIds ?? []),
    ]),
  ].slice(-LIVE_OPERATION_RECEIPT_MAX);
  if (completedLiveOperationIds.some((id) => !receipts.includes(id))) {
    await drafts.mergeLiveOperationReceipts(hash, completedLiveOperationIds);
  }
  const log = drafts.readOperationLog(draftId);
  const review = captureDraftReview({ row, log });
  const saved = chooseDraftRecovery(row, log, pages, completedLiveOperationIds);
  const draft: PendingRestore | null = saved && {
    review,
    phase: "ready",
    fileName,
    hash,
    draftId,
    lastTouched: saved.lastTouched,
    draftModelOverlays: saved.overlays,
    draftModelFormEdits: saved.formEdits,
    draftModelPages: saved.pages,
    draftModelFlowChains: saved.flowChains,
    draftHistory: saved.history,
    completedLiveOperationIds,
  };
  return { draft, draftVersion: review.version, completedLiveOperationIds, origin: saved?.kind };
}

type DraftResolution =
  | { kind: "applied" | "missing" }
  | { kind: "changed"; draft: PendingRestore };

/** Refresh an outdated choice using exactly the same recovery rules as open. */
export async function resolvePdfDraft({
  action,
  draft,
  sourcePages,
  completedLiveOperationIds,
}: {
  action: "restore" | "discard";
  draft: PendingRestore;
  sourcePages: PageModel[];
  completedLiveOperationIds: string[];
}): Promise<DraftResolution> {
  const { draftId, review, hash, fileName } = draft;
  const kind = await resolveReviewedDraft({ id: draftId, action, review });
  if (kind !== "changed") return { kind };
  const latest = await readSavedDraft({
    drafts: { ...savedDrafts, readOperationLog },
    draftId, hash, fileName, pages: sourcePages, knownReceipts: completedLiveOperationIds,
  });
  return latest.draft ? { kind, draft: latest.draft } : { kind: "missing" };
}

/**
 * Resolve every read before admitting a resident editor. A cold open uses
 * the saved draft. A resumed tab always keeps its own model and Undo stack,
 * even if another window changed the saved draft in the meantime.
 */
export async function preparePdfRecovery({
  drafts,
  source,
  hash,
  pages,
  fileName,
  snapshot,
}: {
  drafts: IntakePorts["drafts"];
  source: DocumentSource;
  hash: string;
  pages: PageModel[];
  fileName: string;
  snapshot?: SuspendedPdfSnapshot;
}): Promise<PdfRecovery> {
  const sourceId = draftIdFor(hash, source);
  const position = snapshot
    ? resumeDraftPosition({ snapshot, draftId: sourceId })
    : { kind: "untracked" } satisfies DraftPosition;
  if (snapshot?.draftState?.kind === "current" && snapshot.draftVersion !== undefined) {
    // Keep the last observed version. Reading a newer row here would let
    // the next save overwrite an edit the reader has never seen.
    return {
      kind: "resume",
      snapshot,
      position,
      choice: { kind: "current" },
      draftVersion: snapshot.draftVersion,
      completedLiveOperationIds: snapshot.completedLiveOperationIds,
    };
  }

  const state = matchingChoice({ state: snapshot?.draftState, sourceId, hash });
  const draftId = snapshot ? state?.draftId ?? sourceId : await drafts.claim(hash, sourceId);
  const { draft, draftVersion, completedLiveOperationIds, origin } = await readSavedDraft({
    drafts, draftId, hash, fileName, pages, knownReceipts: snapshot?.completedLiveOperationIds ?? [],
  });
  if (!snapshot) {
    const metadata = { draftVersion, completedLiveOperationIds };
    if (!draft) return { ...metadata, kind: "original" };
    // A log still needs promotion, and a failed claim must write a copy
    // to the destination rather than treating the fallback row as ours.
    return {
      ...metadata, kind: "restore", draft,
      position: {
        kind: origin === "stored" && draftId === sourceId ? "saved" : "pending",
        draftId: sourceId,
      },
    };
  }

  const resume = (choice: ResumeChoice): PdfRecovery => ({
    kind: "resume",
    snapshot,
    choice,
    position: choice.kind === "current" || choice.kind === "restored"
      ? position
      : { kind: "untracked" },
    draftVersion,
    completedLiveOperationIds,
  });
  if (!draft) return resume({ kind: "current" });
  if (state?.kind === "pending" || state?.kind === "deferred") {
    return resume({ kind: state.kind, draft });
  }
  // Before choices were stored, the snapshot could be an edited original
  // with a separate protected draft. Never infer permission to replace it.
  // A newer save can have the same visible page but a different Undo
  // timeline. It still needs review before the old session can replace it.
  const changed = state?.kind === "restored" && position.kind === "saved" && (
    origin === "log" ||
    snapshot.draftVersion?.revision !== draftVersion?.revision ||
    snapshot.draftVersion?.lastTouched !== draftVersion?.lastTouched
  );
  if (changed || exportSnapshotKey(restoredDraftModel(draft)) !== exportSnapshotKey(snapshot.model)) {
    return resume({ kind: "deferred", draft });
  }
  if (state?.kind === "restored") return resume({ kind: "restored", draft });
  return {
    ...resume({ kind: "current" }),
    draftVersion: snapshot.draftVersion === undefined ? draftVersion : snapshot.draftVersion,
  };
}

/** Install once, after opening the source and before activating the tab. */
export function installPdfRecovery({
  editor,
  plan,
  pageIndex,
}: {
  editor: PdfEditorStoreApi;
  plan: PdfRecovery;
  pageIndex: number | undefined;
}): DraftNotices {
  if (plan.kind === "original") return {};
  const originalModel = editor.getState().model;
  let draft: PendingRestore;
  if (plan.kind === "resume") {
    const { choice } = plan;
    restoreSuspendedPdfSnapshot(editor, {
      ...plan.snapshot,
      completedLiveOperationIds: plan.completedLiveOperationIds,
    });
    rememberDraftLoad({ state: editor.getState(), position: plan.position });
    if (choice.kind === "current") return {};
    if (choice.kind !== "restored") {
      return { draftRestore: { mode: choice.kind, draft: choice.draft } };
    }
    draft = choice.draft;
  } else {
    draft = plan.draft;
    editor.getState().loadSavedDraft({
      model: restoredDraftModel(draft),
      history: draft.draftHistory,
      completedLiveOperationIds: draft.completedLiveOperationIds,
    });
    // Positions refer to the visible order, including inserted or blank pages.
    const restored = editor.getState();
    rememberDraftLoad({ state: restored, position: plan.position });
    const { pages, overlays } = restored.model;
    const page = pages[pageIndex ?? 0] ?? pages[0];
    if (page && page.id !== restored.activePageId) restored.setActivePage(page.id);
    restored.setCollapsedNoteIds(filterExistingCollapsedNoteIds(restored.collapsedNoteIds, overlays));
    restored.setCollapsedCalloutIds(filterExistingCollapsedCalloutIds(restored.collapsedCalloutIds, overlays));
  }
  return {
    restoredDraft: {
      draft,
      originalModel,
      committedModel: editor.getState().model,
    },
  };
}
