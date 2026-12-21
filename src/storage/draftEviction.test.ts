import "../test/setupDom";
import { afterEach, beforeEach, expect, test } from "bun:test";
import Dexie from "dexie";
import { HASH, highlight, page } from "../test/twoWindowDraft";
import { draftIdFor } from "./draftIdentity";
import { protectOpenDrafts } from "./draftProtection";
import type { DraftModelRecord } from "./draftsDb";
import { readOperationLog, writeOperationLog } from "./operationLog";

const { db } = await import("./draftsDb");
const { drafts, __draftsTest, DraftSaveError } = await import("./drafts");

const second = "a".repeat(64);
const third = "b".repeat(64);
const book = "c".repeat(64);
const receipt = "1".repeat(64);
const logKey = "shiori:oplog:v1:" + HASH;
const model = (mark: string) => ({ pages: [page], overlays: [highlight(mark)] });

function file({ id = HASH, bytes = 16_384, touched = 10, mark = "original" } = {}) {
  return {
    id,
    fileName: id.slice(0, 4) + ".pdf",
    fileSize: bytes,
    pdfBytes: new Uint8Array(bytes),
    createdAt: 1,
    lastTouched: touched,
    model: model(mark),
    history: [],
    completedLiveOperationIds: [],
  };
}

const cleanup: Array<() => void> = [];
const originalStorage = Object.getOwnPropertyDescriptor(navigator, "storage");

function estimate(read: () => Promise<StorageEstimate>) {
  Object.defineProperty(navigator, "storage", { configurable: true, value: { estimate: read } });
}

function available(bytes: number) {
  estimate(async () => ({ quota: 1_000_000, usage: 1_000_000 - bytes }));
}

// Only the requested write fails. A second writer, cleanup and the retry
// still use real IndexedDB transactions.
function pressure({ id = book, attempts = 1 } = {}) {
  let left = attempts;
  function reject(key: unknown) {
    if (key === id && left > 0) {
      left--;
      throw new DOMException("Full", "QuotaExceededError");
    }
  }
  function create(_key: unknown, row: DraftModelRecord) { reject(row.id); }
  function update(_changes: unknown, key: string) { reject(key); }
  db.draftModels.hook("creating", create);
  db.draftModels.hook("updating", update);
  cleanup.push(() => {
    db.draftModels.hook("creating").unsubscribe(create);
    db.draftModels.hook("updating").unsubscribe(update);
  });
}

function onDelete(act: (id: string) => void) {
  db.draftModels.hook("deleting", act);
  cleanup.push(() => db.draftModels.hook("deleting").unsubscribe(act));
}

function notices() {
  return drafts.getEvictionNotices().map(entry => entry.fileName);
}

async function mark(id: string) {
  return (await drafts.get(id))?.model.overlays[0]?.id;
}

async function row(id: string) {
  const result = await db.draftModels.get(id);
  if (!result) throw new Error("Missing seed");
  return result;
}

async function save({ canWrite = () => true }: { canWrite?: () => boolean } = {}) {
  return drafts.putIfCurrent({ ...file({ id: book, bytes: 4_096 }), canWrite, expectedVersion: null });
}

beforeEach(async () => {
  localStorage.clear();
  await __draftsTest.reset();
  available(500_000);
});

afterEach(async () => {
  for (const stop of cleanup.splice(0).reverse()) stop();
  __draftsTest.setQuotaCapBytes(undefined);
  if (originalStorage) Object.defineProperty(navigator, "storage", originalStorage);
  else Reflect.deleteProperty(navigator, "storage");
  localStorage.clear();
  await __draftsTest.reset();
});

test("a same-millisecond save in another reader survives even when its marks did not change", async () => {
  const first = await drafts.put(file());
  let revision = first.revision;
  pressure();
  estimate(async () => {
    revision = (await drafts.put(file())).revision;
    return {};
  });
  expect(await save()).not.toBeNull();
  expect(revision).not.toBe(first.revision);
  expect((await drafts.get(HASH))?.revision ?? null).toBe(revision);
  expect(notices()).toEqual([]);
});

test("changed legacy models and entirely new files are not candidates", async () => {
  await drafts.put(file());
  const original = await row(HASH);
  delete original.revision;
  await db.draftModels.put(original);
  pressure();
  estimate(async () => {
    await db.draftModels.put({ ...original, model: model("newer") });
    await drafts.put(file({ id: second, touched: 3, mark: "other" }));
    return {};
  });
  await save();
  expect(await mark(HASH)).toBe("newer");
  expect(await mark(second)).toBe("other");
  expect(notices()).toEqual([]);
});

test("a competing cleanup already made enough room for the retry", async () => {
  await drafts.put(file());
  await drafts.put(file({ id: second, touched: 11 }));
  pressure();
  estimate(async () => {
    await drafts.remove(HASH);
    return {};
  });
  await save();
  expect(await mark(second)).toBe("original");
  expect(await mark(book)).toBe("original");
  expect(notices()).toEqual([]);
});

test("a new or previously damaged recovery record blocks automatic removal", async () => {
  await drafts.put(file());
  await drafts.put(file({ id: second, touched: 11 }));
  localStorage.setItem(logKey, "{");
  pressure();
  estimate(async () => {
    writeOperationLog(second, model("pending"), 22);
    return {};
  });
  await save();
  expect(await mark(HASH)).toBe("original");
  expect(localStorage.getItem(logKey)).toBe("{");
  expect(await mark(second)).toBe("original");
  expect(readOperationLog(second)?.model.overlays[0]?.id).toBe("pending");
  expect(notices()).toEqual([]);
});

test("a log written during deletion stays recoverable when the sweep returns", async () => {
  await drafts.put(file());
  pressure();
  onDelete(id => { writeOperationLog(id, model("late"), 13); });
  await save();
  expect(readOperationLog(HASH)?.model.overlays[0]?.id).toBe("late");
  expect(await mark(HASH)).toBe("original");
  expect(notices()).toEqual([]);
});

test("a reviewed backup cannot be removed if the incoming save lost a race", async () => {
  await drafts.put(file());
  pressure();
  estimate(async () => {
    await drafts.put(file({ id: book, mark: "winner" }));
    return {};
  });
  await expect(save()).rejects.toMatchObject({ kind: "conflict" });
  expect(await mark(book)).toBe("winner");
  expect(await mark(HASH)).toBe("original");
  expect(notices()).toEqual([]);
});

test("a newly discovered v1 fallback also invalidates the incoming save", async () => {
  await drafts.put(file());
  pressure();
  estimate(async () => {
    await db.drafts.put(file({ id: book, mark: "legacy" }));
    return {};
  });
  await expect(save()).rejects.toMatchObject({ kind: "conflict" });
  expect(await mark(book)).toBe("legacy");
  expect(await mark(HASH)).toBe("original");
  expect(notices()).toEqual([]);
});

test("a canceled editor never evicts other drafts while waiting for the browser estimate", async () => {
  await drafts.put(file());
  let allowed = true;
  pressure();
  estimate(async () => {
    allowed = false;
    return {};
  });
  expect(await save({ canWrite: () => allowed })).toBeNull();
  expect(await mark(book)).toBeUndefined();
  expect(await mark(HASH)).toBe("original");
  expect(notices()).toEqual([]);
});

test("loss of authority during a batch rolls back every removal", async () => {
  await drafts.put(file({ bytes: 2_600 }));
  await drafts.put(file({ id: second, touched: 11, bytes: 2_600 }));
  let allowed = true;
  pressure();
  available(0);
  onDelete(() => { allowed = false; });
  expect(await save({ canWrite: () => allowed })).toBeNull();
  expect(await mark(book)).toBeUndefined();
  expect(await mark(HASH)).toBe("original");
  expect(await mark(second)).toBe("original");
  expect(notices()).toEqual([]);
});

test("an interrupted second removal leaves no partial cleanup and the save can still recover", async () => {
  await drafts.put(file({ bytes: 2_600 }));
  await drafts.put(file({ id: second, touched: 11, bytes: 2_600 }));
  await db.drafts.put(file({ bytes: 100 }));
  pressure();
  available(0);
  let fault = false;
  onDelete(id => {
    if (id === second) {
      fault = true;
      throw new DOMException("Offline", "AbortError");
    }
  });
  expect(await save()).not.toBeNull();
  expect(fault).toBe(true);
  expect(await mark(HASH)).toBe("original");
  expect(await mark(second)).toBe("original");
  expect(await __draftsTest.counts()).toEqual({ legacy: 1, models: 3, blobs: 3, receipts: 0 });
  expect(notices()).toEqual([]);
});

test("a physical shortage requires enough eligible space before touching any closed work", async () => {
  await drafts.put(file({ bytes: 512 }));
  await drafts.put(file({ id: second, touched: 11 }));
  await drafts.put(file({ id: third, touched: 14 }));
  cleanup.push(protectOpenDrafts(() => [second]));
  writeOperationLog(third, model("pending"), 15);
  available(25);
  pressure({ attempts: 2 });
  await expect(save()).rejects.toMatchObject({ kind: "quota" });
  expect(await mark(HASH)).toBe("original");
  expect(await mark(second)).toBe("original");
  expect(await mark(third)).toBe("original");
  expect(notices()).toEqual([]);

  // No eviction committed. A real first attempt can still make room.
  available(4_600);
  pressure();
  expect(await save()).not.toBeNull();
  expect(notices()).toEqual([file().fileName]);
});

test("one retry can reclaim two files with their legacy backups and preserve Live receipts", async () => {
  const first = file({ bytes: 1_600 });
  const next = file({ id: second, touched: 11, bytes: 2_500 });
  await drafts.put(first);
  await db.drafts.put(first);
  await drafts.put(next);
  await drafts.put(file({ id: third, touched: 12 }));
  await drafts.putLiveOperationReceipt(HASH, receipt);
  pressure();
  available(100);
  await save();
  expect(await mark(HASH)).toBeUndefined();
  expect(await mark(second)).toBeUndefined();
  expect(await mark(third)).toBe("original");
  expect(await __draftsTest.counts()).toEqual({ models: 2, blobs: 2, legacy: 0, receipts: 1 });
  expect(await drafts.getLiveOperationReceipts(HASH)).toEqual([receipt]);
  expect(notices()).toEqual([first.fileName, next.fileName]);
});

test("a model update needs space for the edits, without charging the entire stored PDF again", async () => {
  await drafts.put(file({ bytes: 4_096 }));
  const existing = file({ id: book, bytes: 256_000 });
  await drafts.put(existing);
  await drafts.put(file({ id: second, touched: 11, bytes: 4_096 }));
  available(10);
  pressure();
  await drafts.put({ ...existing, model: model("new") });
  expect(await mark(book)).toBe("new");
  expect(await mark(second)).toBe("original");
  expect(notices()).toEqual([file().fileName]);
});

test("an incoming PDF that must be rewritten cannot use the model-only budget", async () => {
  await drafts.put(file({ bytes: 4_096 }));
  const existing = file({ id: book, bytes: 256_000 });
  await drafts.put(existing);
  available(10);
  pressure({ attempts: 2 });
  await expect(drafts.put({ ...existing, fileName: "renamed.pdf" })).rejects.toMatchObject({ kind: "quota" });
  expect((await drafts.get(book))?.fileName).toBe(existing.fileName);
  expect(await mark(HASH)).toBe("original");
  expect(notices()).toEqual([]);
});

test("an opaque shortage touches only the oldest eligible file even beside a huge draft", async () => {
  await drafts.put(file({ bytes: 4_096 }));
  await drafts.put(file({ id: second, touched: 11, bytes: 4_096 }));
  await drafts.put(file({ id: third, touched: 12, bytes: 400_000 }));
  estimate(async () => { throw new DOMException("Blocked", "SecurityError"); });
  pressure();
  await save();
  expect(await mark(book)).toBe("original");
  expect(await mark(second)).toBe("original");
  expect(await mark(third)).toBe("original");
  expect(notices()).toEqual([file().fileName]);
});

test("a failed replacement is visible but repeated edits cannot erase the next file", async () => {
  await drafts.put(file());
  await drafts.put(file({ id: second, touched: 11 }));
  const changes: string[][] = [];
  cleanup.push(drafts.subscribe(() => changes.push(notices())));
  pressure({ attempts: 4 });
  await expect(save()).rejects.toBeInstanceOf(DraftSaveError);
  const dropped = [file().fileName];
  expect(notices()).toEqual(dropped);
  expect(changes).toContainEqual(dropped);
  await expect(save()).rejects.toMatchObject({ kind: "quota" });
  expect(notices()).toEqual(dropped);
  expect(await mark(second)).toBe("original");
  expect(await mark(book)).toBeUndefined();

  await save();
  pressure();
  await drafts.put(file({ id: book, bytes: 4_096, mark: "recovered" }));
  expect(await mark(book)).toBe("recovered");
  expect(await mark(second)).toBeUndefined();
  expect(notices()).toEqual([...dropped, file({ id: second }).fileName]);
});

test("an unlucky file does not disable recovery for a different book", async () => {
  await drafts.put(file());
  await drafts.put(file({ id: second, touched: 11 }));
  pressure({ attempts: 2 });
  await expect(save()).rejects.toMatchObject({ kind: "quota" });
  pressure({ id: third });
  await drafts.put(file({ id: third }));
  expect(await mark(third)).toBe("original");
  expect(notices()).toEqual([file().fileName, file({ id: second }).fileName]);
});

test("a pressure retry does not immediately evict the version it just spared", async () => {
  await drafts.put(file());
  const fresh = { ...await row(HASH), revision: "changed", model: model("fresh") };
  __draftsTest.setQuotaCapBytes(0);
  pressure();
  estimate(async () => {
    await db.draftModels.put(fresh);
    return {};
  });
  await save();
  expect(await mark(HASH)).toBe("fresh");
  expect(notices()).toEqual([]);
  // The next direct save still enforces the ordinary app cap.
  await drafts.put(file({ id: book, bytes: 4_096, mark: "next" }));
  expect(await mark(book)).toBe("next");
  expect(notices()).toEqual([file().fileName]);
});

test("a normal sweep cannot silently delete a version replaced after its scan", async () => {
  await drafts.put(file());
  __draftsTest.setQuotaCapBytes(0);
  let change: Promise<string> | undefined;
  function replace(current: DraftModelRecord) {
    if (!change && current.id === HASH) {
      change = Dexie.ignoreTransaction(() => db.draftModels.put({
        ...current, revision: "competing", model: model("competing"),
      }));
    }
    return current;
  }
  db.draftModels.hook("reading", replace);
  try {
    await drafts.cleanup();
    await change;
  } finally {
    db.draftModels.hook("reading").unsubscribe(replace);
  }
  expect(await mark(HASH)).toBe("competing");
  expect(notices()).toEqual([]);
});

test("a normal sweep protects open source aliases, crash recovery and unknown registrations", async () => {
  const path = draftIdFor(HASH, { type: "path", path: "/tmp/open.pdf" });
  await drafts.put(file());
  await drafts.put(file({ id: second, touched: 11 }));
  await drafts.put(file({ id: third, touched: 12 }));
  cleanup.push(protectOpenDrafts(() => [path]));
  writeOperationLog(second, model("recovery"), 17);
  __draftsTest.setQuotaCapBytes(0);
  const key = "shiori:open-drafts:v1:damaged";
  localStorage.setItem(key, "{");
  await drafts.cleanup();
  expect(notices()).toEqual([]);
  localStorage.removeItem(key);
  await drafts.cleanup();
  expect(notices()).toEqual([file({ id: third }).fileName]);
  expect(await mark(HASH)).toBe("original");
  expect(await mark(second)).toBe("original");
  expect(readOperationLog(second)?.model.overlays[0]?.id).toBe("recovery");
});

test("blocked storage never grants permission to evict a saved file", async () => {
  await drafts.put(file());
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  if (!descriptor) throw new Error("Missing browser storage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    get() { throw new DOMException("Blocked", "SecurityError"); },
  });
  try {
    __draftsTest.setQuotaCapBytes(0);
    await drafts.cleanup();
    pressure();
    await save();
  } finally {
    Object.defineProperty(globalThis, "localStorage", descriptor);
  }
  expect(await mark(HASH)).toBe("original");
  expect(await mark(book)).toBe("original");
});

test("an invalid byte count cannot authorize deleting a healthy file", async () => {
  await drafts.put(file());
  await drafts.put(file({ id: second, touched: 11 }));
  await db.draftModels.update(second, { storageBytes: Number.NaN });
  __draftsTest.setQuotaCapBytes(0);
  await drafts.cleanup();
  expect(await mark(HASH)).toBe("original");
  expect(await mark(second)).toBe("original");
  expect(notices()).toEqual([]);
});

test("two refused writes after the same snapshot share credit for the same reclaimed bytes", async () => {
  await drafts.put(file());
  await drafts.put(file({ id: second, touched: 11 }));
  pressure();
  pressure({ id: third });
  const gate = Promise.withResolvers<void>();
  let arrivals = 0;
  estimate(async () => {
    if (++arrivals === 2) gate.resolve();
    await gate.promise;
    return {};
  });
  await Promise.all([save(), drafts.put(file({ id: third, bytes: 4_096, touched: 22 }))]);
  expect(await mark(second)).toBe("original");
  expect(await mark(book)).toBe("original");
  expect(await mark(third)).toBe("original");
  expect(notices()).toEqual([file().fileName]);
});

test("opening a file while its removal is queued rolls back the sweep", async () => {
  await drafts.put(file());
  let shown = false;
  cleanup.push(protectOpenDrafts(() => shown ? [HASH] : []));
  pressure();
  onDelete(() => { shown = true; });
  await save();
  expect(shown).toBe(true);
  expect(await mark(HASH)).toBe("original");
  expect(notices()).toEqual([]);
});

function withHistory(id: string, shared = true) {
  const pages = Array.from({ length: 68 }, (_, i) => ({ ...page, id: "p" + i, sourceIndex: i }));
  const history = Array.from({ length: 4 }, (_, i) => ({
    ...model("edit-" + i), pages: shared ? pages : structuredClone(pages),
  }));
  return { ...file({ id, bytes: 4_096 }), model: { ...model("now"), pages }, history };
}

for (const spare of [false, true]) {
  test("including shared page trees once preserves the full history, spare file " + spare, async () => {
    await drafts.put(file());
    if (spare) await drafts.put(file({ id: second, touched: 11, bytes: 32_768 }));
    pressure();
    available(150);
    const incoming = withHistory(book);
    await drafts.put(incoming);
    expect((await drafts.get(book))?.history).toHaveLength(incoming.history.length);
    if (spare) expect(await mark(second)).toBe("original");
    expect(notices()).toEqual([file().fileName]);
  });
}

test("different page trees still require room even if their text is identical", async () => {
  await drafts.put(file());
  await drafts.put(file({ id: second, touched: 11, bytes: 32_768 }));
  pressure();
  available(150);
  await drafts.put(withHistory(book, false));
  expect(notices()).toEqual([file().fileName, file({ id: second }).fileName]);
});

test("a cold draft cannot free its shared pages four times", async () => {
  await drafts.put(withHistory(HASH));
  pressure({ attempts: 2 });
  available(150);
  await expect(drafts.put(file({ id: book, bytes: 25_000 }))).rejects.toMatchObject({ kind: "quota" });
  expect(await mark(HASH)).toBe("now");
  expect(notices()).toEqual([]);
});

test("a stale v1 measurement cannot expose an unrelated draft to a second eviction", async () => {
  await drafts.put(file({ bytes: 256 }));
  await db.drafts.put(file({ bytes: 8_192 }));
  await drafts.put(file({ id: second, touched: 11 }));
  pressure();
  estimate(async () => {
    await drafts.remove(HASH);
    return { quota: 6_000, usage: 6_000 };
  });
  await save();
  expect(await mark(second)).toBe("original");
  expect(notices()).toEqual([]);
});
