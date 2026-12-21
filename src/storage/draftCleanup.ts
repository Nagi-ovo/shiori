import { snapshotKeyFromJson } from "../shared/snapshotKey";
import { recordEvictions } from "./draftEvictionNotices";
import { sharedPageBytes } from "./draftHistory";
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

function stillReviewed({ item, current }: {
  item: ReviewedDraft;
  current: DraftModelRecord | undefined;
}): boolean {
  return !!current && current.lastTouched === item.lastTouched &&
    current.storageBytes === item.storageBytes && revisionOf(current) === item[proof].revision;
}

function stillClosed({ item, owners }: { item: ReviewedDraft; owners: DraftProtection }): boolean {
  if (owners.kind === "unavailable" || owners.protectedIds.has(item.id)) return false;
  const expected = item[proof].log;
  const latest = reviewOperationLog(item);
  return expected.kind === "checked" && latest.kind === "checked" && latest.key === expected.key;
}

// Called only inside the transaction that checked the version. The v1
// backup can still be opened. Live receipts belong to all copies of the
// same PDF and must survive either form of cleanup.
async function deleteCopies(id: string) {
  await Promise.all([
    db.drafts.delete(id),
    db.pdfBlobs.delete(id),
    db.draftModels.delete(id),
  ]);
}

async function removeClosedDraft(item: ReviewedDraft) {
  const { id } = item;
  const { log } = item[proof];
  if (log.kind === "unavailable") return "kept";
  // A registration can change while awaiting the database lock. Refresh
  // Web Locks outside IndexedDB, then re-read membership inside the write.
  const status = await refreshDraftProtection();
  if (status.kind === "unavailable" || status.protectedIds.has(id)) return "kept";
  const removed = await db.transaction("rw", db.drafts, db.pdfBlobs, db.draftModels, async () => {
    const current = await db.draftModels.get(id);
    if (!stillReviewed({ item, current }) || !stillClosed({ item, owners: readDraftProtection() })) return false;
    await deleteCopies(id);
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

// Automatic cleanup has no authority to clear a recovery log, including
// an unreadable one. Its other preconditions are the same as in Settings.
type QuotaRequest =
  | { kind: "limit"; capBytes: number; protectId?: string }
  | {
    kind: "retry";
    protectId: string;
    bytes: number;
    canWrite: () => boolean;
    accepts: (current: Pick<DraftModelRecord, "lastTouched" | "revision"> | undefined) => boolean;
  };

// v1 migration intentionally kept the source PDF. Count it once here, then
// use only primary keys to check which copies survived a competing cleanup.
async function legacySizes() {
  const sizes = new Map<string, number>();
  for (const row of await db.drafts.toArray()) {
    const data: unknown = row.pdfBytes;
    if (!(data instanceof ArrayBuffer || ArrayBuffer.isView(data))) {
      throw new Error("Unknown draft size");
    }
    sizes.set(row.id, data.byteLength);
  }
  return sizes;
}

function total(sizes: Iterable<number>) {
  let bytes = 0;
  for (const size of sizes) {
    if (!Number.isSafeInteger(size) || size < 0) throw new Error("Invalid draft size");
    bytes += size;
  }
  return bytes;
}

export async function legacyDraftBytes() {
  return total((await legacySizes()).values());
}

async function freeSpace() {
  try {
    const { usage, quota } = await navigator.storage.estimate();
    if (typeof quota === "number" && Number.isFinite(quota) && quota > 0 &&
        typeof usage === "number" && Number.isFinite(usage) && usage >= 0) {
      return Math.max(0, quota - usage);
    }
  } catch {
    // Private mode and older WebViews may lack an estimate.
  }
  return undefined;
}

// A real refusal despite apparently ample space (or no estimate) warrants
// one oldest eligible file. Charging a percentage of every unrelated draft
// could otherwise discard many small files beside one large book.
async function shortage({ request, stored }: { request: QuotaRequest; stored: number }) {
  if (request.kind === "limit") return stored - request.capBytes;
  const free = await freeSpace();
  return free === undefined ? 1 : Math.max(1, request.bytes - free);
}

class KeepDrafts extends Error {}

/** Only the original versions may pay for this request. Re-read the budget
 * under the same write lock as deletion. A second sweep can have finished
 * while the browser was reporting usage or resolving Web Locks. */
async function sweep(request: QuotaRequest): Promise<boolean> {
  const rows = await db.draftModels.orderBy("lastTouched").toArray();
  const legacy = await legacySizes();
  const stored = total(rows.map(row => row.storageBytes)) + total(legacy.values());
  if (!stored || (request.kind === "limit" && stored <= request.capBytes)) return false;
  const candidates = rows.filter(row => row.id !== request.protectId).map(review).filter(item => {
    const { log } = item[proof];
    return log.kind === "checked" && log.key === null;
  });
  if (!candidates.length) return false;
  const budget = await shortage({ request, stored });
  const allowed = () => request.kind === "limit" || request.canWrite();
  if (!allowed()) return false;
  const before = await refreshDraftProtection();
  if (before.kind === "unavailable" || !allowed()) return false;
  const { protectedIds } = before;

  async function reclaim() {
    const [live, backups] = await Promise.all([
      db.draftModels.toArray(),
      db.drafts.toCollection().primaryKeys(),
    ]);
    const byId = new Map(live.map(row => [row.id, row]));
    const remaining = new Set(backups);
    if (request.kind === "retry") {
      const id = request.protectId;
      const current = byId.get(id) ?? (remaining.has(id) ? await db.drafts.get(id) : undefined);
      if (!request.accepts(current)) return [];
    }
    if (!allowed()) return [];

    // An unknown backup or a damaged byte count cannot justify removing a
    // healthy file. Never read PDF blobs to calculate the current budget.
    if (backups.some(id => !legacy.has(id))) return [];
    const liveBytes = total(live.map(row => row.storageBytes)) +
      total(backups.map(id => legacy.get(id) ?? 0));
    const credit = request.kind === "limit"
      ? Math.max(0, stored - liveBytes)
      : rows.reduce((sum, row) => sum + Math.max(0,
        row.storageBytes - (byId.get(row.id)?.storageBytes ?? 0)), 0) +
        total([...legacy].filter(([id]) => !remaining.has(id)).map(([, size]) => size));
    if (credit >= budget) return [];

    const owners = readDraftProtection();
    const chosen: ReviewedDraft[] = [];
    let estimated = credit;
    let reclaimable = credit;
    for (const item of candidates) {
      const current = byId.get(item.id);
      if (!current || protectedIds.has(item.id) || !stillReviewed({ item, current }) ||
          !stillClosed({ item, owners })) continue;
      // If the closed files together cannot cover the request, leave them
      // intact. Within that set prefer the smallest LRU prefix that could
      // suffice, since neither the engine nor JSON predicts exact disk use.
      if (estimated < budget) chosen.push(item);
      const bytes = item.storageBytes + (remaining.has(item.id) ? legacy.get(item.id) ?? 0 : 0);
      estimated += bytes;
      reclaimable += bytes - (request.kind === "retry" ? sharedPageBytes(current) : 0);
      if (reclaimable >= budget) break;
    }
    // A partial cap sweep is useful even when open drafts alone pass it.
    if (!chosen.length || (request.kind === "retry" && reclaimable < budget)) return [];
    await Promise.all(chosen.map(item => deleteCopies(item.id)));
    const finalOwners = readDraftProtection();
    if (!allowed() || chosen.some(item => !stillClosed({ item, owners: finalOwners }))) {
      throw new KeepDrafts();
    }
    return chosen.map(item => item.fileName);
  }

  const removed = await db.transaction("rw", db.drafts, db.pdfBlobs, db.draftModels, reclaim);
  if (!removed.length) return false;
  recordEvictions(removed, Date.now());
  return true;
}

// Housekeeping failures cannot undo a durable save or prevent the one
// retry. Unknown measurements and canceled sweeps never authorize deletion.
export async function enforceQuota(request: QuotaRequest): Promise<boolean> {
  try {
    return await sweep(request);
  } catch (error) {
    if (!(error instanceof KeepDrafts)) {
      console.warn("Draft quota cleanup skipped", { reason: request.kind, error });
    }
    return false;
  }
}
