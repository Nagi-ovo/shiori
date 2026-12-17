import { snapshotKeyFromJson } from "../shared/snapshotKey";
import {
  readDraftProtection, refreshDraftProtection, watchDraftProtection, type DraftProtection,
} from "./draftProtection";
import { db, notifyChanged, subscribe, type DraftModelRecord } from "./draftsDb";
import { clearReviewedLog, reviewOperationLog, type ReviewedLog } from "./operationLog";

// Retain neither the PDF nor the history in Settings. Review belongs to
// the list entry, so a later click cannot authorize a newer saved copy.
const proof = Symbol("draft review");
export type ReviewedDraft = Readonly<Pick<DraftModelRecord,
  "id" | "fileName" | "fileSize" | "lastTouched" | "storageBytes"
> & {
  [proof]: { revision: string; log: ReviewedLog };
}>;

export type DraftCleanupResult = {
  deleted: number;
  /** Opened, changed, unavailable or gone since review. */
  kept: ReviewedDraft[];
  /** The row is gone but crash recovery can still bring back edits. */
  recovery: ReviewedDraft[];
  /** Only these transactions failed and can be retried. */
  failed: ReviewedDraft[];
};

function revisionOf(row: DraftModelRecord): string {
  // Old clients had only millisecond timestamps. Two different edits
  // can land in the same millisecond, so compare their actual contents.
  if (row.revision == null) return snapshotKeyFromJson(JSON.stringify(row));
  if (typeof row.revision !== "string") throw new Error("Invalid draft revision");
  return "revision:" + row.revision;
}

function review(row: DraftModelRecord): ReviewedDraft {
  const { id, fileName, fileSize, lastTouched, storageBytes } = row;
  if (typeof id !== "string" || typeof fileName !== "string" ||
      !Number.isFinite(fileSize) || !Number.isFinite(storageBytes) ||
      !Number.isFinite(lastTouched) || !Number.isFinite(new Date(lastTouched).getTime())) {
    throw new Error("Unreadable draft metadata");
  }
  return {
    id, fileName, fileSize, lastTouched, storageBytes,
    [proof]: { revision: revisionOf(row), log: reviewOperationLog({ id }) },
  };
}

export async function listReviewedDrafts(): Promise<ReviewedDraft[]> {
  const rows = await db.draftModels.orderBy("lastTouched").reverse().toArray();
  return rows.map(review);
}

export type ListedDraft = {
  kind: "open" | "closed" | "unknown";
  draft: ReviewedDraft;
};

export type DraftListing =
  | { kind: "failed" }
  | { kind: "ready"; entries: ListedDraft[] };

/** Track availability independently of the versions the reader saw.
 * A remote tab opening or closing never silently replaces those versions.
 * A local save or cleanup refreshes the list, not a decision in progress. */
export function watchReviewedDrafts(receive: (listing: DraftListing) => void) {
  let generation = 0;
  let snapshot: ReviewedDraft[] | undefined;
  let ownership: DraftProtection | undefined;
  function deliver() {
    if (!snapshot || !ownership) return;
    const owners = ownership;
    const unavailable = owners.kind === "unavailable" ||
      snapshot.some(item => item[proof].log.kind === "unavailable");
    receive({
      kind: "ready",
      entries: snapshot.map(draft => ({
        draft,
        kind: unavailable ? "unknown" : owners.protectedIds.has(draft.id) ? "open" : "closed",
      })),
    });
  }

  async function load() {
    const request = ++generation;
    try {
      const current = await listReviewedDrafts();
      if (request !== generation) return;
      snapshot = current;
      deliver();
    } catch {
      if (request !== generation) return;
      snapshot = undefined;
      receive({ kind: "failed" });
    }
  }
  const stopProtection = watchDraftProtection(state => {
    ownership = state;
    deliver();
  });
  const stopChanges = subscribe(load);
  void load();
  return () => {
    generation++;
    stopChanges();
    stopProtection();
  };
}

async function removeClosedDraft(item: ReviewedDraft) {
  const { id, lastTouched } = item;
  const { revision, log } = item[proof];
  if (log.kind === "unavailable") return "kept";
  // A registration can change while awaiting the database lock. Refresh
  // Web Locks outside IndexedDB, then re-read membership inside the write.
  const status = await refreshDraftProtection();
  if (status.kind === "unavailable" || status.protectedIds.has(id)) return "kept";
  const removed = await db.transaction("rw", db.drafts, db.pdfBlobs, db.draftModels, async () => {
    const current = await db.draftModels.get(id);
    if (!current || current.lastTouched !== lastTouched || revisionOf(current) !== revision) return false;
    const latest = reviewOperationLog({ id });
    if (latest.kind !== "checked" || latest.key !== log.key) return false;
    const active = readDraftProtection();
    if (active.kind === "unavailable" || active.protectedIds.has(id)) return false;
    // A v1 backup can still be opened. The Live retry ledger belongs to
    // all copies of these bytes, so it is not part of this transaction.
    await Promise.all([
      db.drafts.delete(id),
      db.pdfBlobs.delete(id),
      db.draftModels.delete(id),
    ]);
    return true;
  });
  if (!removed) return "kept";
  return clearReviewedLog({ id, expected: log.key }) ? "deleted" : "recovery";
}

// The transaction promise can settle before another native completion
// listener publishes recovery data. A key-only read observes the committed
// batch, without retaining model data or retrying a committed removal.
async function checkRemoved({ removed, result }: {
  removed: ReviewedDraft[];
  result: DraftCleanupResult;
}) {
  if (!removed.length) return;
  let saved: Set<string>;
  try {
    const ids = removed.map(item => item.id);
    saved = new Set(await db.draftModels.where("id").anyOf(ids).primaryKeys());
  } catch {
    result.recovery.push(...removed);
    return;
  }
  for (const item of removed) {
    const log = reviewOperationLog(item);
    if (saved.has(item.id)) result.kept.push(item);
    else if (log.kind !== "checked" || log.key !== null) result.recovery.push(item);
    else result.deleted++;
  }
}

export async function deleteReviewedDrafts({ items }: {
  items: readonly ReviewedDraft[];
}): Promise<DraftCleanupResult> {
  const result: DraftCleanupResult = { deleted: 0, kept: [], recovery: [], failed: [] };
  const removed: ReviewedDraft[] = [];
  for (const item of items) {
    try {
      const outcome = await removeClosedDraft(item);
      if (outcome === "deleted") removed.push(item);
      else result[outcome].push(item);
    } catch {
      result.failed.push(item);
    }
  }
  await checkRemoved({ removed, result });
  // Also replace an outdated list when another window won the race.
  if (result.deleted || result.recovery.length || result.kept.length) notifyChanged();
  return result;
}
