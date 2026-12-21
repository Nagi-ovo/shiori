import { snapshotKeyFromJson } from "../shared/snapshotKey";
import type { DraftWriteVersion } from "./drafts";
import { db, notifyChanged, type Draft } from "./draftsDb";
import { clearOperationLog, readOperationLog, type OperationLogEntry } from "./operationLog";

/** The two recovery sources that were available to the reader. */
export type DraftReview = {
  version: DraftWriteVersion | null;
  logKey: string | null;
};

function logKey(log: OperationLogEntry | null) {
  // Separate writes can have the same millisecond timestamp, including in
  // older builds that did not record the revision beneath the log.
  return log ? snapshotKeyFromJson(JSON.stringify(log)) : null;
}

export function captureDraftReview({
  row,
  log,
}: {
  row: Pick<Draft, "lastTouched" | "revision"> | undefined;
  log: OperationLogEntry | null;
}): DraftReview {
  return {
    version: row ? { lastTouched: row.lastTouched, revision: row.revision ?? null } : null,
    logKey: logKey(log),
  };
}

/**
 * A decision only applies to the copy that was offered. Compare and, for
 * Discard, remove it in one transaction across windows. The independent
 * Live receipt ledger survives even an explicit rejection of the draft.
 */
export async function resolveReviewedDraft({
  id,
  action,
  review,
}: {
  id: string;
  action: "restore" | "discard";
  review: DraftReview;
}): Promise<"applied" | "changed" | "missing"> {
  const result = await db.transaction(
    action === "discard" ? "rw" : "r",
    db.drafts,
    db.draftModels,
    db.pdfBlobs,
    async () => {
      const row = await db.draftModels.get(id) ?? await db.drafts.get(id);
      const log = readOperationLog(id);
      if (!row && !log) return "missing";
      const current = captureDraftReview({ row, log });
      if (
        current.version?.lastTouched !== review.version?.lastTouched ||
        current.version?.revision !== review.version?.revision ||
        current.logKey !== review.logKey
      ) return "changed";
      if (action === "discard") {
        await Promise.all([
          db.drafts.delete(id),
          db.draftModels.delete(id),
          db.pdfBlobs.delete(id),
        ]);
      }
      return "applied";
    },
  );
  if (result !== "applied") return result;
  // A crash log lives in localStorage, outside the transaction. A second
  // window can land one while IndexedDB commits. Leave that new work alone.
  const changed = logKey(readOperationLog(id)) !== review.logKey;
  if (action === "discard") {
    if (!changed && review.logKey !== null) clearOperationLog(id);
    notifyChanged();
  }
  return changed ? "changed" : "applied";
}
