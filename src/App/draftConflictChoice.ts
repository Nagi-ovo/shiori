import { DraftConflict } from "../editor/hooks/draftRecovery";
import { DraftSaveError } from "../storage/drafts";

type Decision = {
  discard: () => void;
  exportCopy: (openExport: () => void) => void;
  dismiss: () => void;
};

/**
 * The editor owns the refusal. The shell owns what was trying to leave
 * (tab, window or app). A second request can target a different destination
 * even when the same refused copy is still open.
 */
export function createDraftConflictChoice() {
  let current: Decision | null = null;
  let unsubscribe: (() => void) | null = null;
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };

  return {
    // Reported draft failures already have a warning. Only a live refusal
    // authorizes Discard. Other errors still need the caller's fallback.
    handleBlockedLeave({ error, leave }: { error: unknown; leave: () => void }): boolean {
      if (!(error instanceof DraftSaveError)) return false;
      if (!(error instanceof DraftConflict) || error.signal.aborted) return true;

      const settle = () => {
        if (current !== decision) return false;
        unsubscribe?.();
        unsubscribe = null;
        current = null;
        notify();
        return true;
      };
      const decision: Decision = {
        dismiss: settle,
        discard() {
          if (settle() && error.discard()) leave();
        },
        exportCopy(openExport) {
          if (settle() && !error.signal.aborted) openExport();
        },
      };
      unsubscribe?.();
      current = decision;
      error.signal.addEventListener("abort", settle);
      unsubscribe = () => error.signal.removeEventListener("abort", settle);
      notify();
      return true;
    },
    current: () => current,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export type DraftConflictChoice = ReturnType<typeof createDraftConflictChoice>;

/** The window's choice; the dialog in AppDialogs shows it. */
export const draftConflictChoice = createDraftConflictChoice();
