import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useEditorStore, useEditorStoreApi } from "../store/store";
import drafts, { DraftSaveError } from "../../storage/drafts";
import { storageErrorMessage } from "../../storage/errors";
import type { DraftSyncState, SaveStatus } from "./draftSyncState";
import { isModelClean } from "../../pdf/model/clean";
import { useDraftStorageUsage } from "./useDraftStorageUsage";
import { createDraftRecovery } from "./draftRecovery";
import { draftIdForPayload } from "../../storage/draftIdentity";
import {
  beginDraftWrite,
  draftPosition,
  observedDraftVersion,
} from "../../storage/draftVersions";

export type { DraftSyncState, SaveStatus } from "./draftSyncState";

export const SAVE_DEBOUNCE_MS = 800;

// Save after the first edit, including an Undo all the way back to the
// clean source. A restore decision suspends both autosave and crash logs.
// Closing, switching files and suspension all join the same pending save.
//
// Drafts and the op-log are keyed by the draft id (storage/draftIdentity.ts):
// the hash, qualified by the path or web file handle the document opened
// from, so the same bytes in two tabs keep two drafts. Live receipts stay
// keyed by the hash alone.
export function useDraftSync(
  hash: string | null,
  disabled = false,
  isExported?: () => boolean,
): DraftSyncState {
  const editorStore = useEditorStoreApi();
  const opened = useEditorStore((s) => s.opened);
  const model = useEditorStore((s) => s.model);
  const undoStack = useEditorStore((s) => s.undoStack);
  const completedLiveOperationIds = useEditorStore(
    (s) => s.completedLiveOperationIds,
  );
  const undoCount = undoStack.length;
  const draftId = hash && opened ? draftIdForPayload(hash, opened) : hash;

  const [status, setStatus] = useState<SaveStatus>("idle");
  const [lastTouched, setLastTouched] = useState<number | null>(null);
  const [failure, setFailure] = useState<DraftSyncState["failure"]>(null);
  const [holdsRefusedEdits, setHoldsRefusedEdits] = useState(false);
  const [recovery] = useState(() => createDraftRecovery({ onHold: setHoldsRefusedEdits }));
  // A restore decision ends the previous attempt. Resuming saves must not
  // redisplay that warning before another write has even started.
  if (disabled && failure !== null) setFailure(null);

  const { usedBytes, realUsedBytes, quotaBytes, persisted, refreshAfterSave } =
    useDraftStorageUsage();

  const timerRef = useRef<number | null>(null);
  const dirtyRef = useRef(false);
  // Unlike undoStack.length, this survives a complete Undo back to the source
  // model. The clean revision still has to delete an older saved draft.
  const persistenceStartedRef = useRef(false);
  const saveDrainInFlightRef = useRef<Promise<void> | null>(null);
  // Keep a mutable snapshot of the latest inputs so the timer callback always
  // flushes current state even if the timer was scheduled with stale values.
  // A layout effect publishes the new revision before async IndexedDB work can
  // resume and incorrectly mark an intervening edit as durable.
  const latestRef = useRef({
    saveSession: 0,
    disabled,
    opened,
    model,
    undoStack,
    completedLiveOperationIds,
    hash,
    draftId,
  });
  const discardedRef = useRef<Pick<
    typeof latestRef.current, "model" | "undoStack" | "completedLiveOperationIds"
  > | null>(null);
  useLayoutEffect(() => {
    const previous = latestRef.current;
    const switched = previous.draftId !== draftId || previous.opened?.doc !== opened?.doc;
    const discarded = discardedRef.current;
    if (discarded && (
      switched ||
      discarded.model !== model ||
      discarded.undoStack !== undoStack ||
      discarded.completedLiveOperationIds !== completedLiveOperationIds
    )) {
      discardedRef.current = null;
    }
    if (switched) {
      persistenceStartedRef.current = false;
      recovery.reset();
    } else if (previous.completedLiveOperationIds !== completedLiveOperationIds) {
      // A Live commit can be immediately undone before React observes a
      // non-empty undo stack. The new receipt reference still proves a real
      // authorized edit occurred and its clean revision must be persisted.
      persistenceStartedRef.current = true;
    }
    if (disabled) recovery.pause();
    // A new edit can queue behind a write in progress. A new document
    // or draft decision revokes it, even after saves are enabled again.
    latestRef.current = {
      saveSession: switched || previous.disabled !== disabled
        ? previous.saveSession + 1
        : previous.saveSession,
      disabled,
      opened,
      model,
      undoStack,
      completedLiveOperationIds,
      hash,
      draftId,
    };
    // Saving a real edit can leave an empty history. Conversely, the
    // history brought in by an ordinary open needs no write at all.
    const position = draftPosition(latestRef.current);
    if (opened && hash && (undoStack.length || position !== "untracked")) {
      persistenceStartedRef.current = true;
    }
    // A native quit can arrive before passive effects.
    dirtyRef.current = Boolean(
      !disabled && !discardedRef.current && opened && hash &&
        persistenceStartedRef.current && position !== "saved",
    );
  }, [
    disabled,
    opened,
    model,
    undoStack,
    completedLiveOperationIds,
    hash,
    draftId,
    recovery,
  ]);

  // A reopened PDF can have the same storage key as the previous one.
  // Reset the visible save state and timers for the new handle too.
  useEffect(() => {
    const current = latestRef.current;
    const saved = draftPosition(current) === "saved" && observedDraftVersion(current.opened);
    setStatus(saved ? "saved" : "idle");
    setLastTouched(saved ? saved.lastTouched : null);
    setFailure(null);
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, [draftId, opened?.doc]);

  useLayoutEffect(() => () => {
    const last = latestRef.current;
    latestRef.current = { ...last, saveSession: last.saveSession + 1 };
    dirtyRef.current = false;
    recovery.reset();
  }, [recovery]);

  const discard = useCallback(() => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = null;
    // Include an edit already in the store but not yet published by React.
    const { model, undoStack, completedLiveOperationIds } = editorStore.getState();
    discardedRef.current = { model, undoStack, completedLiveOperationIds };
    dirtyRef.current = false;
    setStatus("idle");
    setFailure(null);
  }, [editorStore]);

  // Persist one immutable revision. Only that same revision may clear dirty
  // state or the crash-recovery operation log; if the user edits while the
  // write is awaiting IndexedDB, the drain loop below immediately saves again.
  const performSave = useCallback(async () => {
    const wasDiscarded = recovery.watchDiscard();
    const snap = latestRef.current;
    if (!snap.opened || !snap.hash || !snap.draftId) {
      dirtyRef.current = false;
      return;
    }
    const write = beginDraftWrite({ opened: snap.opened, draftId: snap.draftId, inputs: snap });
    const canWrite = () =>
      latestRef.current.saveSession === snap.saveSession &&
      !wasDiscarded() &&
      write.isCurrent();
    const check = { expectedVersion: write.expectedVersion, canWrite };
    try {
      const now = Date.now();
      const clean = isModelClean(snap.model, snap.opened.sourcePages);
      let cleanRemovalSucceeded = false;
      const liveOperationReceipts = [...snap.completedLiveOperationIds];
      if (liveOperationReceipts.length > 0) {
        // The ledger is independent of draft recovery. Persist it first so a
        // clean-baseline save cannot delete the final durable idempotency copy.
        await drafts.mergeLiveOperationReceipts(
          snap.hash,
          liveOperationReceipts,
        );
        if (!canWrite()) return;
      }
      if (clean) {
        cleanRemovalSucceeded = await drafts.removeIfCurrent({ id: snap.draftId, ...check });
        if (!cleanRemovalSucceeded && !canWrite()) return;
        if (cleanRemovalSucceeded && !write.commit(null)) return;
      } else {
        const writtenVersion = await drafts.putIfCurrent({
          id: snap.draftId,
          fileName: snap.opened.fileName,
          fileSize: snap.opened.fileSize,
          pdfBytes: snap.opened.bytes,
          model: snap.model,
          history: snap.undoStack,
          completedLiveOperationIds: liveOperationReceipts,
          lastTouched: now,
          // Another window on the same file may have saved since this one
          // last read or wrote the row; its work must not be replaced.
          ...check,
        });
        if (!writtenVersion) return;
        if (wasDiscarded()) {
          // Discarded while this write was in flight (the other window's row
          // had gone, so it was accepted): take this copy back out.
          if (await drafts.removeIfCurrent({ id: snap.draftId, expectedVersion: writtenVersion })) {
            write.commit(null);
          }
          return;
        }
        if (!write.commit(writtenVersion)) return;
      }

      if (wasDiscarded() || latestRef.current.saveSession !== snap.saveSession) return;
      const current = latestRef.current === snap;
      recovery.settle({
        id: snap.draftId,
        accepted: !clean || cleanRemovalSucceeded,
        pending: current ? null : latestRef.current,
      });
      if (current) {
        setLastTouched(clean ? null : now);
        setStatus(clean ? "idle" : "saved");
        setFailure(null);
        dirtyRef.current = false;
      }

      refreshAfterSave();
    } catch (err) {
      if (latestRef.current.saveSession !== snap.saveSession || !write.isCurrent()) return;
      // A strict caller still gets the result, but a late refusal cannot
      // bring back the warning or the guard for edits already discarded.
      if (wasDiscarded()) throw err;
      console.error("Draft save failed:", err);
      // All reported writes reject with a draft error so a blocked close
      // can distinguish them from unrelated errors that still need notice.
      const draftError = err instanceof DraftSaveError
        ? err
        : new DraftSaveError("transient", storageErrorMessage(err));
      if (draftError !== err) draftError.cause = err;
      setFailure({ kind: draftError.kind });
      setStatus("error");
      if (draftError.kind === "conflict") {
        throw recovery.refuse({ id: snap.draftId, cause: draftError, discard });
      }
      throw draftError;
    }
  }, [discard, recovery, refreshAfterSave]);

  // One shared drain serializes autosave, explicit close, tab switching, and
  // app exit. Every caller joins the same promise; a revision that arrives
  // mid-write keeps `dirtyRef` true, so the loop cannot resolve on stale data.
  const drainLatestSave = useCallback((): Promise<void> => {
    const inFlight = saveDrainInFlightRef.current;
    if (inFlight) return inFlight;
    const promise = (async () => {
      // The previous save may have been awaiting the database when
      // the reader set a draft aside. Never drain the protected model.
      while (dirtyRef.current && !latestRef.current.disabled) await performSave();
    })();
    saveDrainInFlightRef.current = promise;
    const clearInFlight = () => {
      if (saveDrainInFlightRef.current === promise) {
        saveDrainInFlightRef.current = null;
      }
    };
    void promise.then(clearInFlight, clearInFlight);
    return promise;
  }, [performSave]);

  // Trigger debounced save whenever model changes AFTER a real edit.
  useEffect(() => {
    if (disabled) {
      // A restore decision is pending; keep the on-disk draft untouched and
      // cancel any timer scheduled before suppression kicked in.
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      return;
    }
    if (!opened || !draftId || !dirtyRef.current) return;
    const { saveSession } = latestRef.current;
    const clean = isModelClean(model, opened.sourcePages);

    setStatus(clean ? "saving" : "dirty");
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);

    if (clean) {
      void drainLatestSave().catch(() => undefined);
      return;
    }

    const cancelBackup = recovery.schedule({
      snapshot: latestRef.current,
      onUnavailable() {
        // The model is too large for localStorage or storage is unavailable.
        // Start the main save now to keep the crash window short.
        if (timerRef.current !== null) window.clearTimeout(timerRef.current);
        timerRef.current = null;
        void drainLatestSave().catch(() => undefined);
      },
    });
    timerRef.current = window.setTimeout(() => {
      if (latestRef.current.saveSession !== saveSession) return;
      setStatus("saving");
      void drainLatestSave().catch(() => undefined);
    }, SAVE_DEBOUNCE_MS);

    return () => {
      cancelBackup();
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, [opened, model, draftId, undoStack, completedLiveOperationIds, drainLatestSave, disabled, recovery]);

  const flushPendingSave = useCallback(async (throwOnError: boolean) => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    // Don't drain to disk while a restore decision is pending — that is
    // exactly the overwrite we are protecting the un-restored draft from.
    if (latestRef.current.disabled) return;
    // After a discard nothing is dirty, but a save it overtook may still be
    // undoing itself; a quit right after must not cut that short.
    if (!dirtyRef.current) return void (await saveDrainInFlightRef.current?.catch(() => undefined));
    // The IndexedDB write below is async and reads before it writes, so a
    // page torn down on pagehide can lose it. Land the pending op-log tier
    // synchronously first; a successful save clears it again.
    recovery.flush(latestRef.current);
    setStatus("saving");
    try {
      await drainLatestSave();
    } catch (err) {
      const refused = err instanceof DraftSaveError && err.kind === "conflict";
      if (throwOnError && !(refused && isExported?.())) throw err;
    }
  }, [drainLatestSave, isExported, recovery]);

  const flushNow = useCallback(
    () => flushPendingSave(false),
    [flushPendingSave],
  );
  const flushNowOrThrow = useCallback(
    () => flushPendingSave(true),
    [flushPendingSave],
  );

  // Opening the original suspends saves. Escape can leave a new edit
  // in memory without giving permission to replace the saved draft.
  const visibleStatus: SaveStatus = disabled ? (undoCount ? "dirty" : "idle") : status;
  return useMemo(
    () => ({
      status: visibleStatus,
      hash,
      lastTouched: disabled ? null : lastTouched,
      failure,
      usedBytes,
      realUsedBytes,
      quotaBytes,
      persisted,
      flushNow,
      flushNowOrThrow,
      holdsRefusedEdits,
    }),
    [
      disabled,
      failure,
      flushNow,
      flushNowOrThrow,
      hash,
      holdsRefusedEdits,
      lastTouched,
      persisted,
      quotaBytes,
      realUsedBytes,
      visibleStatus,
      usedBytes,
    ],
  );
}
