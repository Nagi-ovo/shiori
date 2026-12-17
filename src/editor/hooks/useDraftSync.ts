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
import {
  clearOperationLog,
  readOperationLog,
  writeOperationLog,
} from "../../storage/operationLog";
import { draftIdForPayload } from "../../storage/draftIdentity";
import {
  beginDraftWrite,
  draftPosition,
  observedDraftVersion,
} from "../../storage/draftVersions";

export type { DraftSyncState, SaveStatus } from "./draftSyncState";

export const SAVE_DEBOUNCE_MS = 800;
const OPERATION_LOG_DEBOUNCE_MS = 250;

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
  // A restore decision ends the previous attempt. Resuming saves must not
  // redisplay that warning before another write has even started.
  if (disabled && failure !== null) setFailure(null);

  const { usedBytes, realUsedBytes, quotaBytes, persisted, refreshAfterSave } =
    useDraftStorageUsage();

  const timerRef = useRef<number | null>(null);
  const operationLogTimerRef = useRef<number | null>(null);
  const cleanOperationLogStampRef = useRef<number | null>(null);
  const dirtyRef = useRef(false);
  // Unlike undoStack.length, this survives a complete Undo back to the source
  // model. The clean revision still has to delete an older saved draft.
  const persistenceStartedRef = useRef(false);
  // Two windows on one file share a draft id, so every save names the row this
  // one last saw. Once a save is refused, no crash logs go there until an
  // open reads the row again.
  const conflictedDraftIdRef = useRef<string | null>(null);
  // Bumped by discardRefusedEdits: a save begun before it must not land.
  const discardGenerationRef = useRef(0);
  const ownLogStampRef = useRef<number | null>(null);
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
      ownLogStampRef.current = null;
      cleanOperationLogStampRef.current = null;
      if (opened?.draftVersion) conflictedDraftIdRef.current = null;
    } else if (previous.completedLiveOperationIds !== completedLiveOperationIds) {
      // A Live commit can be immediately undone before React observes a
      // non-empty undo stack. The new receipt reference still proves a real
      // authorized edit occurred and its clean revision must be persisted.
      persistenceStartedRef.current = true;
    }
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
  ]);

  // A reopened PDF can have the same storage key as the previous one.
  // Reset the visible save state and timers for the new handle too.
  useEffect(() => {
    const current = latestRef.current;
    const saved = draftPosition(current) === "saved" && observedDraftVersion(current.opened);
    setStatus(saved ? "saved" : "idle");
    setLastTouched(saved ? saved.lastTouched : null);
    setFailure(null);
    setHoldsRefusedEdits(false);
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (operationLogTimerRef.current !== null) {
      window.clearTimeout(operationLogTimerRef.current);
      operationLogTimerRef.current = null;
    }
  }, [draftId, opened?.doc]);

  useEffect(
    () => () => {
      if (operationLogTimerRef.current !== null) {
        window.clearTimeout(operationLogTimerRef.current);
      }
    },
    [],
  );

  // Persist one immutable revision. Only that same revision may clear dirty
  // state or the crash-recovery operation log; if the user edits while the
  // write is awaiting IndexedDB, the drain loop below immediately saves again.
  const performSave = useCallback(async () => {
    const generation = discardGenerationRef.current;
    const snap = latestRef.current;
    if (!snap.opened || !snap.hash || !snap.draftId) {
      dirtyRef.current = false;
      return;
    }
    const write = beginDraftWrite({ opened: snap.opened, draftId: snap.draftId, inputs: snap });
    const canWrite = () =>
      latestRef.current.saveSession === snap.saveSession &&
      discardGenerationRef.current === generation &&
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
        if (discardGenerationRef.current !== generation) {
          // Discarded while this write was in flight (the other window's row
          // had gone, so it was accepted): take this copy back out.
          if (await drafts.removeIfCurrent({ id: snap.draftId, expectedVersion: writtenVersion })) {
            write.commit(null);
          }
          return;
        }
        if (!write.commit(writtenVersion)) return;
      }

      if (latestRef.current === snap) {
        if (operationLogTimerRef.current !== null) {
          window.clearTimeout(operationLogTimerRef.current);
          operationLogTimerRef.current = null;
        }
        if (!clean || cleanRemovalSucceeded) clearOperationLog(snap.draftId);
        // A refused removal means another writer's draft is newer; the clean
        // log a suspension wrote must not outrank it on the next open.
        else if (
          readOperationLog(snap.draftId)?.lastTouched ===
          cleanOperationLogStampRef.current
        ) {
          clearOperationLog(snap.draftId);
        }
        setLastTouched(clean ? null : now);
        setStatus(clean ? "idle" : "saved");
        setFailure(null);
        setHoldsRefusedEdits(false);
        dirtyRef.current = false;
      }

      refreshAfterSave();
    } catch (err) {
      if (latestRef.current.saveSession !== snap.saveSession || !write.isCurrent()) return;
      // A strict caller still gets the result, but a late refusal cannot
      // bring back the warning or the guard for edits already discarded.
      if (discardGenerationRef.current !== generation) throw err;
      console.error("Draft save failed:", err);
      // All reported writes reject with a draft error so a blocked close
      // can distinguish them from unrelated errors that still need notice.
      const draftError = err instanceof DraftSaveError
        ? err
        : new DraftSaveError("transient", storageErrorMessage(err));
      if (draftError !== err) draftError.cause = err;
      if (draftError.kind === "conflict") {
        conflictedDraftIdRef.current = snap.draftId;
        setHoldsRefusedEdits(true);
        if (operationLogTimerRef.current !== null) {
          window.clearTimeout(operationLogTimerRef.current);
          operationLogTimerRef.current = null;
        }
        const log = readOperationLog(snap.draftId);
        if (log && log.lastTouched === ownLogStampRef.current) clearOperationLog(snap.draftId);
      }
      setFailure({ kind: draftError.kind });
      setStatus("error");
      throw draftError;
    }
  }, [refreshAfterSave]);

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
      if (operationLogTimerRef.current !== null) {
        window.clearTimeout(operationLogTimerRef.current);
        operationLogTimerRef.current = null;
      }
      return;
    }
    if (!opened || !draftId || !dirtyRef.current) return;
    const { saveSession } = latestRef.current;
    const clean = isModelClean(model, opened.sourcePages);

    setStatus(clean ? "saving" : "dirty");
    if (operationLogTimerRef.current !== null) {
      window.clearTimeout(operationLogTimerRef.current);
      operationLogTimerRef.current = null;
    }
    if (!clean) {
      operationLogTimerRef.current = window.setTimeout(() => {
        operationLogTimerRef.current = null;
        if (latestRef.current.saveSession !== saveSession || conflictedDraftIdRef.current === draftId) return;
        ownLogStampRef.current = Date.now();
        const result = writeOperationLog(
          draftId,
          model,
          ownLogStampRef.current,
          observedDraftVersion(opened),
        );
        if (result !== "written") {
          // The op-log second tier couldn't capture this doc (too large for
          // localStorage, or storage unavailable). Don't wait out the longer
          // IndexedDB debounce — flush the primary save now so a crash can't
          // lose more than the current edit burst.
          if (timerRef.current !== null) {
            window.clearTimeout(timerRef.current);
            timerRef.current = null;
          }
          void drainLatestSave().catch(() => undefined);
        }
      }, OPERATION_LOG_DEBOUNCE_MS);
    }
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);

    if (clean) {
      void drainLatestSave().catch(() => undefined);
      return;
    }

    timerRef.current = window.setTimeout(() => {
      if (latestRef.current.saveSession !== saveSession) return;
      setStatus("saving");
      void drainLatestSave().catch(() => undefined);
    }, SAVE_DEBOUNCE_MS);

    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, [opened, model, draftId, undoStack, completedLiveOperationIds, drainLatestSave, disabled]);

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
    if (operationLogTimerRef.current !== null) {
      window.clearTimeout(operationLogTimerRef.current);
      operationLogTimerRef.current = null;
      const { draftId: logId, model: logModel } = latestRef.current;
      if (logId && conflictedDraftIdRef.current !== logId) {
        ownLogStampRef.current = Date.now();
        const base = observedDraftVersion(latestRef.current.opened);
        writeOperationLog(logId, logModel, ownLogStampRef.current, base);
      }
    } else {
      // Undo back to the original deletes the saved draft (or an older log),
      // which cleanup can cut short too. A newer clean log outranks both.
      const { draftId: logId, model: logModel, opened: logOpened } =
        latestRef.current;
      if (
        logId &&
        logOpened &&
        conflictedDraftIdRef.current !== logId &&
        isModelClean(logModel, logOpened.sourcePages) &&
        (observedDraftVersion(logOpened) !== null || readOperationLog(logId))
      ) {
        cleanOperationLogStampRef.current = Math.max(
          Date.now(),
          (observedDraftVersion(logOpened)?.lastTouched ?? 0) + 1,
          (readOperationLog(logId)?.lastTouched ?? 0) + 1,
        );
        writeOperationLog(
          logId,
          logModel,
          cleanOperationLogStampRef.current,
          observedDraftVersion(logOpened),
        );
      }
    }
    setStatus("saving");
    try {
      await drainLatestSave();
    } catch (err) {
      const refused = err instanceof DraftSaveError && err.kind === "conflict";
      if (throwOnError && !(refused && isExported?.())) throw err;
    }
  }, [drainLatestSave, isExported]);

  // Nothing is written: the other window's row stays, and no crash log was
  // kept since the refusal. The next edit is unsaved and protected again.
  const discardRefusedEdits = useCallback(() => {
    const { draftId: current } = latestRef.current;
    if (!current || conflictedDraftIdRef.current !== current) return false;
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = null;
    // The store can already contain a refused edit whose React effects
    // have not run. Discard that revision too, and only that revision.
    const { model, undoStack, completedLiveOperationIds } = editorStore.getState();
    discardedRef.current = { model, undoStack, completedLiveOperationIds };
    dirtyRef.current = false;
    discardGenerationRef.current += 1;
    setStatus("idle");
    setFailure(null);
    setHoldsRefusedEdits(false);
    return true;
  }, [editorStore]);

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
      discardRefusedEdits,
      holdsRefusedEdits,
    }),
    [
      disabled,
      discardRefusedEdits,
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
