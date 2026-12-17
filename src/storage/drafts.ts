import { sharedPageBytes, trimHistory } from "./draftHistory";
import type Dexie from "dexie";
import type { HistoryEntry } from "../editor/store/store";
import {
  db,
  estimateDraftStorage,
  estimateJsonSize,
  notifyChanged,
  subscribe,
  toUint8,
  type Draft,
} from "./draftsDb";
import {
  clearAllOperationLogs,
  clearOperationLog,
  pruneOperationLogs,
} from "./operationLog";
import {
  assertSha256Hex,
  isSha256Hex,
  LIVE_OPERATION_LEDGER_MAX_BYTES,
  LIVE_OPERATION_RECEIPT_MAX,
} from "../live/liveReceiptPolicy";
import {
  isQuotaExceededError,
  storageErrorMessage,
} from "./errors";
import { sanitizeHistory } from "./draftValidation";
import { enforceQuota, legacyDraftBytes } from "./draftCleanup";
import {
  clearEvictionNotices,
  getEvictionNotices,
  recordEvictions,
} from "./draftEvictionNotices";

export { HISTORY_MAX_BYTES, HISTORY_MAX_STEPS } from "./draftHistory";
export { subscribe, type Draft } from "./draftsDb";
export {
  clearEvictionNotices,
  getEvictionNotices,
  type EvictionNotice,
} from "./draftEvictionNotices";
export {
  LIVE_OPERATION_LEDGER_MAX_BYTES,
  LIVE_OPERATION_RECEIPT_MAX,
} from "../live/liveReceiptPolicy";

export const CAP_BYTES = 1024 * 1024 * 1024; // 1 GB total
let capBytesOverrideForTest: number | undefined;
let ledgerCapBytesOverrideForTest: number | undefined;
let persistentStorageAsked = false;
const failedReplacements = new Set<string>();

export type DraftWriteVersion = {
  lastTouched: number;
  revision: string | null;
};

export type DraftMeta = Omit<
  Draft,
  "pdfBytes" | "model" | "history" | "completedLiveOperationIds"
> & {
  storageBytes: number;
};

/** "conflict": another window saved the draft since this writer last saw it. */
export class DraftSaveError extends Error {
  kind: "quota" | "transient" | "conflict";

  constructor(
    kind: "quota" | "transient" | "conflict",
    message: string,
  ) {
    super(message);
    this.name = "DraftSaveError";
    this.kind = kind;
  }
}

function isVersion(
  row: { lastTouched: number; revision?: string | null },
  expected: DraftWriteVersion | null,
): boolean {
  return (
    !!expected &&
    row.lastTouched === expected.lastTouched &&
    (row.revision ?? null) === expected.revision
  );
}

function createDraftRevision(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  return uuid ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function receiptRecordSize(id: string, operationIds: string[]): number {
  return estimateJsonSize({ id, operationIds }) + 128;
}

function ledgerCapBytes(): number {
  return ledgerCapBytesOverrideForTest ?? LIVE_OPERATION_LEDGER_MAX_BYTES;
}

function sanitizeLiveOperationReceipts(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const unique = new Set<string>();
  for (const entry of value) {
    if (isSha256Hex(entry)) {
      unique.add(entry);
    }
  }
  return [...unique].slice(-LIVE_OPERATION_RECEIPT_MAX);
}

/** Read idempotency tombstones without creating a recoverable draft. */
export async function getLiveOperationReceipts(id: string): Promise<string[]> {
  assertSha256Hex(id, "PDF hash");
  const record = await db.liveOperationReceipts.get(id);
  if (!record || record.id !== id) return [];
  return sanitizeLiveOperationReceipts(record.operationIds);
}

async function enforceLiveOperationLedgerQuota(
  protectId?: string,
): Promise<void> {
  const rows = await db.liveOperationReceipts.orderBy("lastTouched").toArray();
  let total = rows.reduce(
    (sum, row) =>
      sum +
      (Number.isSafeInteger(row.storageBytes) && row.storageBytes > 0
        ? row.storageBytes
        : receiptRecordSize(
            row.id,
            sanitizeLiveOperationReceipts(row.operationIds),
          )),
    0,
  );
  const cap = ledgerCapBytes();
  if (total <= cap) return;
  await db.transaction("rw", db.liveOperationReceipts, async () => {
    for (const row of rows) {
      if (total <= cap) break;
      if (row.id === protectId) continue;
      await db.liveOperationReceipts.delete(row.id);
      total -=
        Number.isSafeInteger(row.storageBytes) && row.storageBytes > 0
          ? row.storageBytes
          : receiptRecordSize(
              row.id,
              sanitizeLiveOperationReceipts(row.operationIds),
            );
    }
  });
}

/**
 * Merge successful-operation receipts for one source PDF. Inputs are rejected,
 * not coerced: this ledger is a security boundary used to suppress mutation.
 */
export async function mergeLiveOperationReceipts(
  id: string,
  operationIds: readonly string[],
): Promise<void> {
  assertSha256Hex(id, "PDF hash");
  if (operationIds.length > LIVE_OPERATION_RECEIPT_MAX) {
    throw new RangeError(
      `Receipt batch cannot exceed ${LIVE_OPERATION_RECEIPT_MAX} operation ids`,
    );
  }
  for (const operationId of operationIds) {
    assertSha256Hex(operationId, "Live operation id");
  }
  if (operationIds.length === 0) return;

  const lastTouched = Date.now();
  await db.transaction("rw", db.liveOperationReceipts, async () => {
    const existing = await db.liveOperationReceipts.get(id);
    const merged = new Set(
      sanitizeLiveOperationReceipts(existing?.operationIds),
    );
    for (const operationId of operationIds) merged.add(operationId);
    const bounded = [...merged].slice(-LIVE_OPERATION_RECEIPT_MAX);
    await db.liveOperationReceipts.put({
      id,
      operationIds: bounded,
      lastTouched,
      storageBytes: receiptRecordSize(id, bounded),
    });
  });
  await enforceLiveOperationLedgerQuota(id);
  void requestPersistentStorage();
  notifyChanged();
}

export async function putLiveOperationReceipt(
  id: string,
  operationId: string,
): Promise<void> {
  await mergeLiveOperationReceipts(id, [operationId]);
}

export async function removeLiveOperationReceipts(id: string): Promise<void> {
  assertSha256Hex(id, "PDF hash");
  await db.liveOperationReceipts.delete(id);
  notifyChanged();
}

function quotaCapBytes(): number {
  return capBytesOverrideForTest ?? CAP_BYTES;
}

export async function requestPersistentStorage(): Promise<void> {
  if (persistentStorageAsked) return;
  persistentStorageAsked = true;
  try {
    const storage = navigator.storage;
    if (!storage?.persist || !storage.persisted) return;
    if (!(await storage.persisted())) {
      await storage.persist();
    }
  } catch {
    // Persistence is best-effort. Autosave must never depend on this prompt.
  }
}

export async function get(id: string): Promise<Draft | undefined> {
  const [model, blob] = await Promise.all([
    db.draftModels.get(id),
    db.pdfBlobs.get(id),
  ]);
  if (model && blob) {
    return {
      id,
      fileName: model.fileName,
      fileSize: model.fileSize,
      pdfBytes: toUint8(blob.bytes),
      model: model.model,
      history: sanitizeHistory(model.history),
      completedLiveOperationIds: sanitizeLiveOperationReceipts(
        model.completedLiveOperationIds,
      ),
      createdAt: model.createdAt,
      lastTouched: model.lastTouched,
      revision: model.revision,
    };
  }

  // Compatibility fallback if a v1 row exists but v2 tables were not populated.
  const legacy = await db.drafts.get(id);
  if (!legacy) return undefined;
  return {
    ...legacy,
    history: [],
    completedLiveOperationIds: sanitizeLiveOperationReceipts(
      legacy.completedLiveOperationIds,
    ),
    pdfBytes: toUint8(legacy.pdfBytes),
  };
}

export async function list(): Promise<DraftMeta[]> {
  const rows = await db.draftModels.orderBy("lastTouched").reverse().toArray();
  return rows.map((row) => ({
    id: row.id,
    fileName: row.fileName,
    fileSize: row.fileSize,
    createdAt: row.createdAt,
    lastTouched: row.lastTouched,
    storageBytes: row.storageBytes,
  }));
}

export async function totalBytes(): Promise<number> {
  const [draftRows, receiptRows, legacyBytes] = await Promise.all([
    db.draftModels.toArray(),
    db.liveOperationReceipts.toArray(),
    legacyDraftBytes(),
  ]);
  return (
    draftRows.reduce((total, row) => total + row.storageBytes, 0) +
    receiptRows.reduce(
      (total, row) =>
        total +
        (Number.isSafeInteger(row.storageBytes) && row.storageBytes > 0
          ? row.storageBytes
          : receiptRecordSize(
              row.id,
              sanitizeLiveOperationReceipts(row.operationIds),
            )),
      0,
    ) +
    legacyBytes
  );
}

type DraftInput = Omit<Draft, "createdAt" | "history" | "completedLiveOperationIds"> & {
  createdAt?: number;
  history?: HistoryEntry[];
  completedLiveOperationIds?: string[];
  expectedVersion?: DraftWriteVersion | null;
};

function nextVersion({ lastTouched }: DraftInput) {
  return { revision: createDraftRevision(), lastTouched };
}

export async function put(incoming: DraftInput): Promise<DraftWriteVersion> {
  const version = nextVersion(incoming);
  await persist({ incoming, revision: version.revision });
  return version;
}

// The editor can lose permission while queued on IndexedDB or making
// space for a retry. A revoked save yields no version and no failure UI.
export async function putIfCurrent({
  canWrite, ...incoming
}: DraftInput & {
  expectedVersion: DraftWriteVersion | null;
  canWrite: () => boolean;
}): Promise<DraftWriteVersion | null> {
  if (!canWrite()) return null;
  const version = nextVersion(incoming);
  const written = await persist({ incoming, revision: version.revision, canWrite });
  return written ? version : null;
}

/** Only a revoked save returns false. Errors always reach the caller. */
async function persist({
  incoming, revision, canWrite,
}: {
  incoming: DraftInput;
  revision: string;
  canWrite?: () => boolean;
}): Promise<boolean> {
  const now = Date.now();
  const pdfByteLength = incoming.pdfBytes.byteLength;
  const modelByteLength = estimateJsonSize(incoming.model);
  const { history, byteLength: historyByteLength } = trimHistory(
    incoming.history ?? [],
  );
  const completedLiveOperationIds = sanitizeLiveOperationReceipts(
    incoming.completedLiveOperationIds,
  );
  const receiptByteLength = estimateJsonSize(completedLiveOperationIds);
  const storageBytes = estimateDraftStorage(
    pdfByteLength,
    modelByteLength + historyByteLength + receiptByteLength,
  );
  const { expectedVersion } = incoming;
  const authorized = canWrite ?? (() => true);
  const accepts = (current: Pick<Draft, "lastTouched" | "revision"> | undefined) =>
    !current || expectedVersion === undefined || isVersion(current, expectedVersion);
  let storedPdf = false;
  const writeDraft = async () => db.transaction("rw", db.pdfBlobs, db.draftModels, db.drafts, async () => {
    // Read and conditionally write under the same transaction. An eviction or
    // clear running between an earlier read and this write must not leave a
    // model row whose supposedly-existing source blob was actually deleted.
    const [existingModel, existingBlob] = await Promise.all([
      db.draftModels.get(incoming.id),
      db.pdfBlobs.get(incoming.id),
    ]);
    if (expectedVersion !== undefined) {
      const current = existingModel ?? (await db.drafts.get(incoming.id));
      if (!authorized()) return false;
      if (!accepts(current)) {
        throw new DraftSaveError("conflict", "The draft changed in another window");
      }
    }
    const createdAt =
      existingModel?.createdAt ??
      existingBlob?.createdAt ??
      incoming.createdAt ??
      now;
    storedPdf = !!existingBlob && existingBlob.fileName === incoming.fileName &&
      existingBlob.fileSize === incoming.fileSize;
    if (!existingBlob) {
      await db.pdfBlobs.put({
        id: incoming.id,
        fileName: incoming.fileName,
        fileSize: incoming.fileSize,
        bytes: toUint8(incoming.pdfBytes),
        createdAt,
      });
    } else if (!storedPdf) {
      await db.pdfBlobs.update(incoming.id, {
        fileName: incoming.fileName,
        fileSize: incoming.fileSize,
      });
    }
    await db.draftModels.put({
      id: incoming.id,
      fileName: incoming.fileName,
      fileSize: incoming.fileSize,
      model: incoming.model,
      history,
      completedLiveOperationIds,
      createdAt,
      lastTouched: incoming.lastTouched,
      revision,
      pdfByteLength,
      modelByteLength,
      historyByteLength,
      storageBytes,
    });
    return true;
  });
  let retry = false;
  try {
    if (!(await writeDraft())) return false;
  } catch (err) {
    if (err instanceof DraftSaveError) throw err;
    if (!isQuotaExceededError(err)) {
      throw new DraftSaveError("transient", storageErrorMessage(err));
    }
    if (!authorized()) return false;
    retry = true;
    const { id } = incoming;
    // The existing PDF is in a separate store and usually stays untouched.
    const bytes = storageBytes - (storedPdf ? pdfByteLength : 0) -
      sharedPageBytes({ model: incoming.model, history });
    const evicted = !failedReplacements.has(id) && await enforceQuota({
      kind: "retry", protectId: id, bytes, canWrite: authorized,
      accepts: current => (!storedPdf || !!current) && accepts(current),
    });
    // Chrome only releases space after the cleanup transaction commits.
    // Keep attempting the write, but never pay with a new victim on each
    // autosave if the last replacement still failed.
    if (evicted) failedReplacements.add(id);
    let recovered = false;
    try {
      if (!authorized() || !(await writeDraft())) return false;
      recovered = true;
    } catch (retryErr) {
      if (retryErr instanceof DraftSaveError) throw retryErr;
      throw new DraftSaveError(
        isQuotaExceededError(retryErr) ? "quota" : "transient",
        storageErrorMessage(retryErr),
      );
    } finally {
      if (evicted && !recovered) notifyChanged();
    }
  }
  failedReplacements.delete(incoming.id);
  // A second pass after a retry would immediately reconsider newer versions
  // deliberately spared during the first pass.
  if (!retry) {
    await enforceQuota({ kind: "limit", capBytes: quotaCapBytes(), protectId: incoming.id });
  }
  void requestPersistentStorage();
  notifyChanged();
  return true;
}

async function removeDraftData(id: string): Promise<void> {
  await db.transaction("rw", db.drafts, db.pdfBlobs, db.draftModels, async () => {
    await Promise.all([
      db.drafts.delete(id),
      db.pdfBlobs.delete(id),
      db.draftModels.delete(id),
    ]);
  });
  clearOperationLog(id);
}

/** Automatic clean-baseline path: remove recovery data but retain tombstones. */
export async function removeDraftPreservingLiveOperationReceipts(
  id: string,
): Promise<void> {
  await removeDraftData(id);
  notifyChanged();
}

/**
 * Remove a clean-baseline draft only when it is still the exact row this
 * editor session observed or wrote. IndexedDB serializes this read/delete
 * transaction across browser tabs, so a newer writer cannot be deleted
 * between the comparison and the delete.
 */
export async function removeIfCurrent({
  id, expectedVersion, canWrite,
}: {
  id: string;
  expectedVersion: DraftWriteVersion | null;
  canWrite?: () => boolean;
}): Promise<boolean> {
  let removed = false;
  await db.transaction("rw", db.drafts, db.pdfBlobs, db.draftModels, async () => {
    const [model, legacy] = await Promise.all([
      db.draftModels.get(id),
      db.drafts.get(id),
    ]);
    const current = model ?? legacy;
    if (canWrite && !canWrite()) return;
    if (current && !isVersion(current, expectedVersion)) return;
    await Promise.all([
      db.drafts.delete(id),
      db.pdfBlobs.delete(id),
      db.draftModels.delete(id),
    ]);
    removed = true;
  });
  if (removed) {
    if (!canWrite || canWrite()) clearOperationLog(id);
    notifyChanged();
  }
  return removed;
}

/** Explicit user deletion: forget both recovery data and Live tombstones. */
export async function remove(id: string): Promise<void> {
  await db.transaction(
    "rw",
    db.drafts,
    db.pdfBlobs,
    db.draftModels,
    db.liveOperationReceipts,
    async () => {
      await Promise.all([
        db.drafts.delete(id),
        db.pdfBlobs.delete(id),
        db.draftModels.delete(id),
        db.liveOperationReceipts.delete(id),
      ]);
    },
  );
  clearOperationLog(id);
  notifyChanged();
}

export async function clearAll(): Promise<void> {
  await db.transaction(
    "rw",
    db.drafts,
    db.pdfBlobs,
    db.draftModels,
    db.liveOperationReceipts,
    async () => {
      await Promise.all([
        db.drafts.clear(),
        db.pdfBlobs.clear(),
        db.draftModels.clear(),
        db.liveOperationReceipts.clear(),
      ]);
    },
  );
  failedReplacements.clear();
  clearAllOperationLogs();
  notifyChanged();
}

// Runs on app startup. Drafts are retained until explicit user cleanup or
// storage pressure requires LRU eviction.
export async function cleanup(): Promise<void> {
  const [evicted] = await Promise.all([
    enforceQuota({ kind: "limit", capBytes: quotaCapBytes() }),
    enforceLiveOperationLedgerQuota(),
  ]);
  const activeIds = new Set((await db.draftModels.toArray()).map((row) => row.id));
  const removedLogs = pruneOperationLogs(activeIds);
  if (evicted || removedLogs) notifyChanged();
}

export const drafts = {
  get,
  put,
  putIfCurrent,
  remove,
  removeDraftPreservingLiveOperationReceipts,
  removeIfCurrent,
  getLiveOperationReceipts,
  putLiveOperationReceipt,
  mergeLiveOperationReceipts,
  removeLiveOperationReceipts,
  list,
  totalBytes,
  subscribe,
  cleanup,
  clearAll,
  getEvictionNotices,
  clearEvictionNotices,
};

export const __draftsTest = {
  reset: clearAll,
  // Raw handle so tests can inject storage failures at the table level.
  db: db as Dexie,
  resetPersistentStorageRequest() {
    persistentStorageAsked = false;
  },
  setQuotaCapBytes(capBytes: number | undefined) {
    capBytesOverrideForTest = capBytes;
  },
  setLedgerCapBytes(capBytes: number | undefined) {
    ledgerCapBytesOverrideForTest = capBytes;
  },
  recordEvictions(fileNames: string[], now: number) {
    recordEvictions(fileNames, now);
  },
  async putLegacyRow(row: Draft) {
    await db.drafts.put(row);
  },
  async counts() {
    return {
      legacy: await db.drafts.count(),
      blobs: await db.pdfBlobs.count(),
      models: await db.draftModels.count(),
      receipts: await db.liveOperationReceipts.count(),
    };
  },
};

export default drafts;
