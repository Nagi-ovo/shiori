import type { Store } from "../store/store";
import { isModelClean } from "../../pdf/model/clean";
import { DraftSaveError } from "../../storage/drafts";
import { createDraftRevision, observedDraftVersion } from "../../storage/draftVersions";
import {
  clearOperationLog,
  readOperationLog,
  writeOperationLog,
} from "../../storage/operationLog";

const BACKUP_DELAY_MS = 250;
type Snapshot = Pick<Store, "opened" | "model"> & { draftId: string | null };

/**
 * Only a strict flush of this refused copy can authorize Discard. An error
 * may outlive its editor, so release the callback as well as the dialog.
 */
export class DraftConflict extends DraftSaveError {
  readonly #lifetime = new AbortController();
  readonly signal = this.#lifetime.signal;
  #discard: (() => void) | null;

  constructor({ cause, discard }: { cause: DraftSaveError; discard: () => void }) {
    super("conflict", cause.message);
    this.cause = cause;
    this.#discard = discard;
  }

  revoke() {
    this.#discard = null;
    this.#lifetime.abort();
  }

  discard(): boolean {
    const discard = this.#discard;
    if (!discard) return false;
    this.revoke();
    discard();
    return true;
  }
}

/**
 * Each file has one shared recovery slot. While a different window owns it,
 * no timer or suspension may publish this editor's model there. Undoing or
 * discarding the local copy can end the guard without regaining that slot.
 */
export function createDraftRecovery({ onHold }: { onHold: (held: boolean) => void }) {
  let access: "available" | "foreign" | DraftConflict = "available";
  let timer: number | null = null;
  let discards = 0;
  let ownWrite: { writeId: string; model: Snapshot["model"] } | null = null;

  function transition(next: typeof access) {
    if (access === next) return;
    const previous = access;
    access = next;
    if (previous instanceof DraftConflict) previous.revoke();
    if (previous instanceof DraftConflict || next instanceof DraftConflict) {
      onHold(next instanceof DraftConflict);
    }
  }

  function cancel() {
    if (timer !== null) window.clearTimeout(timer);
    timer = null;
  }

  function retract(id: string) {
    cancel();
    if (ownWrite && readOperationLog(id)?.writeId === ownWrite.writeId) clearOperationLog(id);
    ownWrite = null;
  }

  function backup({ draftId, model, opened }: Snapshot) {
    if (!draftId || !opened || access !== "available") return;
    // A flush after the timer need not republish the same model. Another
    // reader may already have replaced the backup awaiting our transaction.
    if (ownWrite?.model === model) return;
    const base = observedDraftVersion(opened);
    // A clean Undo must outrank both the saved draft and a previous log,
    // even if the browser shuts down before IndexedDB can delete the row.
    const clean = isModelClean(model, opened.sourcePages);
    const prior = clean && readOperationLog(draftId);
    if (clean && !base && !prior) return;
    const now = Math.max(Date.now(), (base?.lastTouched ?? 0) + 1, prior ? prior.lastTouched + 1 : 0);
    const writeId = createDraftRevision();
    const result = writeOperationLog(draftId, model, now, base, { writeId });
    if (result === "written") ownWrite = { writeId, model };
    return result;
  }

  return {
    reset() {
      cancel();
      ownWrite = null;
      transition("available");
    },

    pause() {
      cancel();
      if (access instanceof DraftConflict) transition("foreign");
    },

    schedule({ snapshot, onUnavailable }: { snapshot: Snapshot; onUnavailable: () => void }) {
      cancel();
      if (access !== "available") return cancel;
      timer = window.setTimeout(() => {
        timer = null;
        const result = backup(snapshot);
        if (result && result !== "written") onUnavailable();
      }, BACKUP_DELAY_MS);
      return cancel;
    },

    flush(snapshot: Snapshot) {
      cancel();
      backup(snapshot);
    },

    // A write overtaken by Discard must undo only its own accepted version.
    watchDiscard() {
      const before = discards;
      return () => discards !== before;
    },

    refuse({ id, cause, discard }: { id: string; cause: DraftSaveError; discard: () => void }) {
      retract(id);
      if (access instanceof DraftConflict) return access;
      const conflict = new DraftConflict({
        cause,
        discard() {
          discards++;
          transition("foreign");
          discard();
        },
      });
      transition(conflict);
      return conflict;
    },

    settle({ id, accepted, pending }: {
      id: string;
      accepted: boolean;
      pending: Snapshot | null;
    }) {
      if (!accepted) {
        // Undo reached the original, but another writer still owns the row.
        retract(id);
        if (!pending || access === "available") transition("foreign");
        return;
      }
      transition("available");
      cancel();
      ownWrite = null;
      // An intervening edit may already have waited out its timer against
      // an older base, or while logging was suppressed. Rebase it before
      // the drain attempts the next write, which may itself fail.
      if (pending) backup(pending);
      else clearOperationLog(id);
    },
  };
}
