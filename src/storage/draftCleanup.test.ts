import "../test/setupDom";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { HASH, highlight, page } from "../test/twoWindowDraft";
import { draftIdFor } from "./draftIdentity";
import { createDraftProtection, protectOpenDrafts } from "./draftProtection";
import { readOperationLog, writeOperationLog } from "./operationLog";

const { drafts, __draftsTest } = await import("./drafts");
const { db } = await import("./draftsDb");
const { listReviewedDrafts, deleteReviewedDrafts } = await import("./draftCleanup");

const path = draftIdFor(HASH, { type: "path", path: "/open/report.pdf" });
const sibling = draftIdFor(HASH, { type: "path", path: "/backup/report.pdf" });
const handle = draftIdFor(HASH, { type: "webFileHandle", id: "one" });
const other = "b".repeat(64);
const receipt = "1".repeat(64);
const logKey = "shiori:oplog:v1:" + HASH;
const model = (mark: string) => ({ pages: [page], overlays: [highlight(mark)] });

function report({ id = HASH, mark = "first" } = {}) {
  return {
    id,
    fileName: "report.pdf",
    fileSize: 3,
    pdfBytes: new Uint8Array([1, 2, 3]),
    createdAt: 1,
    lastTouched: 12,
    model: model(mark),
    history: [],
    completedLiveOperationIds: [],
  };
}

async function mark(id: string) {
  return (await drafts.get(id))?.model.overlays[0]?.id;
}

beforeEach(async () => {
  localStorage.clear();
  await __draftsTest.reset();
});

afterEach(async () => {
  localStorage.clear();
  await __draftsTest.reset();
});

test("removing a copy clears its source, migration backup and crash log, preserving independent Live receipts", async () => {
  await drafts.put(report());
  await db.drafts.put(report());
  await drafts.putLiveOperationReceipt(HASH, receipt);
  writeOperationLog(HASH, model("covered"), 18);
  const items = await listReviewedDrafts();
  const result = await deleteReviewedDrafts({ items });
  expect(await drafts.get(HASH)).toBeUndefined();
  expect(readOperationLog(HASH)).toBeNull();
  expect(await drafts.getLiveOperationReceipts(HASH)).toEqual([receipt]);
  expect(await __draftsTest.counts()).toEqual({ legacy: 0, blobs: 0, models: 0, receipts: 1 });
  expect(result.deleted).toBe(1);
});

test("the reviewed set excludes new files, other backups, unrelated recovery and other Live retries", async () => {
  await drafts.put(report({ id: path }));
  await drafts.put(report({ id: handle }));
  const items = await listReviewedDrafts();
  await drafts.put(report({ id: sibling, mark: "new" }));
  await db.drafts.put(report({ id: other, mark: "backup" }));
  await drafts.putLiveOperationReceipt(other, receipt);
  writeOperationLog(HASH, model("log only"), 25);
  const result = await deleteReviewedDrafts({ items });
  expect(await mark(sibling)).toBe("new");
  expect(await mark(other)).toBe("backup");
  expect(readOperationLog(HASH)?.model.overlays[0]?.id).toBe("log only");
  expect(await drafts.getLiveOperationReceipts(other)).toEqual([receipt]);
  expect(await Promise.all([mark(path), mark(handle)])).toEqual([undefined, undefined]);
  expect(result.deleted).toBe(2);
});

for (const id of [path, handle]) {
  test("a newly opened " + id.split("|")[1] + " protects itself and the bare copy only", async () => {
    for (const key of [HASH, sibling, id]) await drafts.put(report({ id: key }));
    const items = await listReviewedDrafts();
    const stop = protectOpenDrafts(() => [id]);
    try {
      const result = await deleteReviewedDrafts({ items });
      expect(await Promise.all([mark(id), mark(HASH), mark(sibling)])).toEqual(["first", "first", undefined]);
      expect(result.kept.map(item => item.id).sort()).toEqual([HASH, id].sort());
      expect(result.deleted).toBe(1);
    } finally {
      stop();
    }
  });
}

test("a new revision at the same time survives even with exactly the same marks", async () => {
  await drafts.put(report());
  const items = await listReviewedDrafts();
  const newer = await drafts.put(report());
  const result = await deleteReviewedDrafts({ items });
  expect(newer.revision).toBeString();
  expect((await drafts.get(HASH))?.revision ?? null).toBe(newer.revision);
  expect(result.kept).toEqual(items);
});

test("two older clients can also save different edits at the same time without revision tokens", async () => {
  await drafts.put(report());
  await db.draftModels.update(HASH, { revision: undefined });
  const items = await listReviewedDrafts();
  await db.draftModels.update(HASH, { model: model("second") });
  await deleteReviewedDrafts({ items });
  expect(await mark(HASH)).toBe("second");
  await deleteReviewedDrafts({ items: await listReviewedDrafts() });
  expect(await mark(HASH)).toBeUndefined();
});

test("a log can change without advancing the timestamp or saved revision", async () => {
  await drafts.put(report());
  writeOperationLog(HASH, model("first"), 14);
  const items = await listReviewedDrafts();
  writeOperationLog(HASH, model("second"), 14);
  await deleteReviewedDrafts({ items });
  expect(readOperationLog(HASH)?.model.overlays[0]?.id).toBe("second");
  expect(await mark(HASH)).toBe("first");
});

test("a damaged recovery string can be deliberately cleared but never mistaken for another one", async () => {
  await drafts.put(report());
  localStorage.setItem(logKey, "\uD800");
  const items = await listReviewedDrafts();
  localStorage.setItem(logKey, "\uD801");
  await deleteReviewedDrafts({ items });
  expect(localStorage.getItem(logKey)).toBe("\uD801");
  expect(await mark(HASH)).toBe("first");
  await deleteReviewedDrafts({ items: await listReviewedDrafts() });
  expect(localStorage.getItem(logKey)).toBeNull();
  expect(await mark(HASH)).toBeUndefined();
});

test("a vanished row leaves its last copy in recovery even when that log still matches", async () => {
  await drafts.put(report());
  writeOperationLog(HASH, model("only"), 14);
  const items = await listReviewedDrafts();
  await db.draftModels.delete(HASH);
  const result = await deleteReviewedDrafts({ items });
  expect(readOperationLog(HASH)?.model.overlays[0]?.id).toBe("only");
  expect(result.kept).toEqual(items);
  expect(await db.pdfBlobs.get(HASH)).toBeDefined();
});

test("a log disappearing while a decision is open also invalidates approval", async () => {
  await drafts.put(report());
  writeOperationLog(HASH, model("initial"), 14);
  const items = await listReviewedDrafts();
  localStorage.removeItem(logKey);
  await deleteReviewedDrafts({ items });
  expect(await mark(HASH)).toBe("first");
});

test("a failed deletion rolls back just its file and retry keeps that specific version", async () => {
  await drafts.put(report({ id: path }));
  await drafts.put(report({ id: handle }));
  await db.drafts.put(report({ id: handle }));
  writeOperationLog(handle, model("held"), 21);
  const items = await listReviewedDrafts();
  const fail = (key: string) => {
    if (key === handle) throw new DOMException("offline", "AbortError");
  };
  db.draftModels.hook("deleting", fail);
  try {
    const result = await deleteReviewedDrafts({ items });
    expect(await mark(path)).toBeUndefined();
    expect(await mark(handle)).toBe("first");
    expect(await db.pdfBlobs.get(handle)).toBeDefined();
    expect(await db.drafts.get(handle)).toBeDefined();
    expect(readOperationLog(handle)?.model.overlays[0]?.id).toBe("held");
    expect(result.failed.map(entry => entry.id)).toEqual([handle]);
    await drafts.put(report({ id: handle, mark: "newer" }));
    const retry = await deleteReviewedDrafts({ items: result.failed });
    expect(retry.kept).toEqual(result.failed);
    expect(await mark(handle)).toBe("newer");
  } finally {
    db.draftModels.hook("deleting").unsubscribe(fail);
  }
});

test("a late recovery write survives commit and is reported separately from a failure", async () => {
  await drafts.put(report());
  const items = await listReviewedDrafts();
  const arrive = () => { writeOperationLog(HASH, model("new"), 23); };
  db.draftModels.hook("deleting", arrive);
  try {
    const result = await deleteReviewedDrafts({ items });
    expect(await mark(HASH)).toBeUndefined();
    expect(readOperationLog(HASH)?.model.overlays[0]?.id).toBe("new");
    expect(result.failed).toEqual([]);
    expect(result.recovery).toEqual(items);
  } finally {
    db.draftModels.hook("deleting").unsubscribe(arrive);
  }
});

test("blocked storage never grants approval, even if access returns after review", async () => {
  await drafts.put(report());
  writeOperationLog(HASH, model("pending"), 17);
  const first = await listReviewedDrafts();
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  if (!descriptor) throw new Error("Expected local storage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    get: () => { throw new DOMException("Blocked", "SecurityError"); },
  });
  let blocked;
  try {
    const result = await deleteReviewedDrafts({ items: first });
    expect(result.deleted).toBe(0);
    blocked = await listReviewedDrafts();
  } finally {
    Object.defineProperty(globalThis, "localStorage", descriptor);
  }
  expect(await mark(HASH)).toBe("first");
  await deleteReviewedDrafts({ items: blocked });
  expect(await mark(HASH)).toBe("first");
  expect(readOperationLog(HASH)?.model.overlays[0]?.id).toBe("pending");
});

test("the last check runs after waiting for a transaction, including a reader that opened in the meantime", async () => {
  await drafts.put(report());
  const items = await listReviewedDrafts();
  let watching = false;
  const stop = protectOpenDrafts(() => watching ? [HASH] : []);
  // The callback runs after the command starts and before the queued
  // read/write transaction can examine the current draft.
  const earlier = db.backendDB().transaction("draftModels", "readwrite");
  earlier.objectStore("draftModels").count().onsuccess = () => { watching = true; };
  try {
    const result = await deleteReviewedDrafts({ items });
    expect(watching).toBe(true);
    expect(await mark(HASH)).toBe("first");
    expect(result.kept).toEqual(items);
  } finally {
    stop();
  }
});


test("a stale answer about lock ownership cannot clear a frozen reader", async () => {
  const key = "shiori:open-drafts:v1:frozen";
  localStorage.setItem(key, JSON.stringify({ at: 10, ids: [HASH] }));
  type Answer = { held: { name: string }[] };
  let release = () => {};
  const empty = new Promise<Answer>(resolve => { release = () => resolve({ held: [] }); });
  let readerLocked = false;
  const guard = createDraftProtection({
    storage: () => localStorage,
    now: () => 900_000,
    sessionId: "cleanup",
    target: null,
    setTimeout: () => 0,
    clearTimeout: () => {},
    locks: {
      request: async () => {},
      query: () => readerLocked ? Promise.resolve({ held: [{ name: key }] }) : empty,
    },
  });
  const first = guard.refreshProtection();
  readerLocked = true;
  const second = guard.refreshProtection();
  await Promise.resolve();
  release();
  await Promise.all([first, second]);
  expect(guard.isDraftProtected(HASH)).toBe(true);
});
