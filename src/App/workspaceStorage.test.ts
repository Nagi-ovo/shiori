import "../test/setupDom";
import { afterEach, describe, expect, test } from "bun:test";
import Dexie from "dexie";
// Dexie may have loaded before setupDom installed IndexedDB.
Dexie.dependencies.indexedDB = globalThis.indexedDB;
Dexie.dependencies.IDBKeyRange = globalThis.IDBKeyRange;
// Loaded after the fake is wired: Dexie binds its IndexedDB at construction.
const { __workspaceTest, getWorkspaceSource } = await import("../storage/workspace");
const { ensureWorkspaceSource, putReservedWorkspaceSource } = await import(
  "./workspaceStorage"
);
const { reservedWorkspaceSourceIds, WORKSPACE_SOURCE_KEY_PREFIX } = await import(
  "../storage/workspaceSourceReservations"
);
const { createDraftProtection } = await import("../storage/draftProtection");

const source = (name: string, savedAt: number) => ({
  kind: "markdown" as const,
  name,
  size: 20,
  bytes: new Uint8Array(20),
  savedAt,
});

describe("reserved workspace source writes", () => {
  afterEach(() => __workspaceTest.reset());

  test("an unreadable index prevents deletion until membership can be checked", async () => {
    const { putWorkspaceSource } = await import("../storage/workspace");
    const { removeWorkspaceSourceIfUnreferenced } = await import("./workspaceStorage");
    const { recordRecent } = await import("../editor/recentDocs");
    const key = "shiori:recent:v1";
    const old = localStorage.getItem(key);
    const id = await putWorkspaceSource(source("Report.md", 1));
    try {
      localStorage.setItem(key, "{incomplete");
      await removeWorkspaceSourceIfUnreferenced(id, []);
      expect((await getWorkspaceSource(id))?.name).toBe("Report.md");
      __workspaceTest.setSourceCapBytes(30);
      const incoming = putReservedWorkspaceSource(source("New.md", 2));
      await expect(incoming).rejects.toThrow();
      expect((await getWorkspaceSource(id))?.name).toBe("Report.md");

      expect(recordRecent({ name: "local.pdf", path: "/local.pdf", pages: 1, size: 24 }))
        .toBe(true);
      await removeWorkspaceSourceIfUnreferenced(id, []);
      expect(await getWorkspaceSource(id)).toBeUndefined();
    } finally {
      if (old === null) localStorage.removeItem(key);
      else localStorage.setItem(key, old);
    }
  });

  test("a hidden document still protects its only local copy through writes and cleanup", async () => {
    const { putWorkspaceSource } = await import("../storage/workspace");
    const {
      getRecent,
      recordRecent,
      updateRecentLastPage,
      forgetRecent,
      attachRecentThumb,
      replaceRecent,
    } = await import("../editor/recentDocs");
    const { removeWorkspaceSourceIfUnreferenced } = await import("./workspaceStorage");
    const id = await putWorkspaceSource(source("Draft.md", 1));
    const missingName = await putWorkspaceSource(source("Old.md", 2));
    const key = "shiori:recent:v1";
    const old = localStorage.getItem(key);
    localStorage.setItem(key, JSON.stringify([
      { name: "future", kind: "unknown", pages: 0, size: 20, savedAt: 2, cacheId: id },
      { cacheId: missingName, kind: "markdown", savedAt: 1, pages: 0, size: 20 },
    ]));
    try {
      expect(getRecent()).toEqual([]);
      await removeWorkspaceSourceIfUnreferenced(missingName, []);
      expect((await getWorkspaceSource(missingName))?.name).toBe("Old.md");
      const paper = { name: "a.pdf", path: "/a.pdf", pages: 8, size: 5 };
      expect(recordRecent(paper)).toBe(true);
      updateRecentLastPage(paper.path, 1);
      attachRecentThumb(paper.path, "data:image/jpeg;base64,/9j/2Q==");
      const previous = getRecent()[0];
      if (!previous) throw new Error("Expected the visible PDF");
      expect(replaceRecent(previous, { ...paper, path: "/b.pdf" })).toBe(true);
      const moved = getRecent()[0];
      if (!moved) throw new Error("Expected the moved PDF");
      expect(moved.lastViewedPageIndex).toBe(1);
      forgetRecent(moved);
      await removeWorkspaceSourceIfUnreferenced(id, []);
      expect((await getWorkspaceSource(id))?.name).toBe("Draft.md");
      __workspaceTest.setSourceCapBytes(50);
      await putReservedWorkspaceSource(source("incoming.md", 3)).catch(() => undefined);
      expect((await getWorkspaceSource(missingName))?.name).toBe("Old.md");
      for (let i = 0; i < 7; i++) {
        expect(recordRecent({ ...paper, path: `/draft-${i}.pdf` })).toBe(true);
      }
      await removeWorkspaceSourceIfUnreferenced(id, []);
      await removeWorkspaceSourceIfUnreferenced(missingName, []);
      expect((await getWorkspaceSource(id))?.name).toBe("Draft.md");
      expect(await getWorkspaceSource(missingName)).toBeUndefined();
      expect(recordRecent({ ...paper, path: "/eighth.pdf" })).toBe(true);
      await removeWorkspaceSourceIfUnreferenced(id, []);
      expect(await getWorkspaceSource(id)).toBeUndefined();
    } finally {
      if (old === null) localStorage.removeItem(key);
      else localStorage.setItem(key, old);
    }
  });

  // Two text working copies saving at once, together over the cap. One may be
  // refused, but a save that reports success must leave its row behind: the
  // tab points at it and reopens from it.
  test("a concurrent write's quota sweep never deletes a row another save reported", async () => {
    __workspaceTest.setSourceCapBytes(30);

    const results = await Promise.allSettled([
      putReservedWorkspaceSource(source("a.md", 2)),
      putReservedWorkspaceSource(source("b.md", 1)),
    ]);

    const saved = results.flatMap((result) =>
      result.status === "fulfilled" ? [result.value] : [],
    );
    expect(saved.length).toBeGreaterThan(0);
    for (const id of saved) expect(await getWorkspaceSource(id)).toBeDefined();
  });

  test("closing a shared tab and admitting new files respect the last open window", async () => {
    const { putWorkspaceSource } = await import("../storage/workspace");
    const { removeWorkspaceSourceIfUnreferenced } = await import("./workspaceStorage");
    const heldElsewhere = await putWorkspaceSource(source("a.md", 1));
    const windowA = createDraftProtection({
      storage: () => localStorage,
      now: Date.now,
      setTimeout: () => 0,
      clearTimeout: () => undefined,
      target: null,
      sessionId: "window-a",
      locks: null,
      keyPrefix: WORKSPACE_SOURCE_KEY_PREFIX,
    });
    const releaseA = windowA.protectOpenDrafts(() => [heldElsewhere]);
    try {
      __workspaceTest.setSourceCapBytes(30);
      await putReservedWorkspaceSource(source("b.md", 2)).catch(() => undefined);
      expect(await getWorkspaceSource(heldElsewhere)).toBeDefined();

      await removeWorkspaceSourceIfUnreferenced(heldElsewhere, []);
      expect((await getWorkspaceSource(heldElsewhere))?.name).toBe("a.md");
    } finally {
      releaseA();
    }
    await removeWorkspaceSourceIfUnreferenced(heldElsewhere, []);
    expect(await getWorkspaceSource(heldElsewhere)).toBeUndefined();
  });

  // Window B reserves and writes its row after this window's write began.
  // Every deletion this write makes must see B's reservation, not the
  // protected set taken when it started.
  test("a write's quota sweep keeps a row another window reserved after it began", async () => {
    const { putWorkspaceSource } = await import("../storage/workspace");
    let heldByB: string[] = [];
    const windowB = createDraftProtection({
      storage: () => localStorage,
      now: Date.now,
      setTimeout: () => 0,
      clearTimeout: () => undefined,
      target: null,
      sessionId: "window-b",
      locks: null,
      keyPrefix: WORKSPACE_SOURCE_KEY_PREFIX,
    });
    const closeB = windowB.protectOpenDrafts(() => heldByB);
    try {
      __workspaceTest.setSourceCapBytes(30);
      const writingA = putReservedWorkspaceSource({ ...source("a.md", 2), id: "row-a" });
      // A's write has started and taken its protected set.
      await Promise.resolve();
      await Promise.resolve();
      heldByB = ["row-b"];
      windowB.republishOpenDrafts();
      await putWorkspaceSource({ ...source("b.md", 1), id: "row-b" }, new Set(["row-a", "row-b"]));
      await writingA.catch(() => undefined);

      expect(await getWorkspaceSource("row-b")).toBeDefined();
    } finally {
      closeB();
    }
  });

  // Its tab would only have appeared after the password, so nothing else
  // gives the dropped file's reserved row back.
  test("dismissing the password prompt of a dropped PDF gives up its cache row", async () => {
    const { makePasswordPromptRetryable } = await import("./tabLifecyclePorts");
    const input = await ensureWorkspaceSource({
      kind: "pdf",
      name: "locked.pdf",
      size: 4,
      bytes: new Uint8Array([0x25, 0x50, 0x44, 0x46]),
    });
    if (!input.cacheId) throw new Error("Expected the upload to be reserved");
    const cacheId = input.cacheId;

    makePasswordPromptRetryable({ input: { ...input, kind: "snapshot" }, options: {} });

    expect(reservedWorkspaceSourceIds()).not.toContain(cacheId);
    await Bun.sleep(0);
    expect(await getWorkspaceSource(cacheId)).toBeUndefined();
  });
});
