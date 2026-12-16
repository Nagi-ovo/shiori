import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { DocumentKind } from "../documents/types";
import {
  canReopenRecent,
  createRecentFeed,
  forgetRecent,
  getRecent,
  getRecentLastPage,
  hasRecentEntry,
  recentMatchesFile,
  recentEntryKey,
  recordMergedPdfRecent,
  recordRecent,
  replaceRecent,
  updateRecentLastPage,
} from "./recentDocs";

const RECENT_KEY = "shiori:recent:v1";

const mobile = { nativePaths: false, webFileHandles: false, workspaceSourceCache: true };
const desktop = { ...mobile, nativePaths: true };
const web = { ...mobile, webFileHandles: true };

class MemoryStorage implements Storage {
  private readonly data = new Map<string, string>();
  get length(): number {
    return this.data.size;
  }
  clear(): void {
    this.data.clear();
  }
  getItem(key: string): string | null {
    return this.data.get(key) ?? null;
  }
  key(index: number): string | null {
    return Array.from(this.data.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.data.delete(key);
  }
  setItem(key: string, value: string): void {
    this.data.set(key, value);
  }
}

class FailingStorage extends MemoryStorage {
  override setItem(): void {
    throw new Error("quota exceeded");
  }
}

describe("Recent documents", () => {
  let original: Storage | undefined;

  beforeEach(() => {
    original = globalThis.localStorage;
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: new MemoryStorage(),
    });
  });

  afterEach(() => {
    if (original) {
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: original,
      });
    }
  });

  test("recovers file identity and position independently from damaged previews", () => {
    localStorage.setItem(RECENT_KEY, JSON.stringify([
      null,
      { name: "notes.md", size: 92, pages: 0, savedAt: 5, kind: "markdown",
        webFileHandleId: "source", cacheId: "draft", textPreview: { title: "Later" } },
      { name: "clipping.html", cacheId: "clip", kind: "html", htmlPreview: ["old"] },
      { name: "book.pdf", pages: 40, size: 20, savedAt: 30, cacheId: "book",
        path: "  ", webFileHandleId: 33, thumb: false, lastViewedPageIndex: 15 },
      { name: "article.MD", savedAt: 0, cacheId: "other", kind: { id: "old" },
        textPreview: "Remember this", size: -1, pages: "none" },
    ]));
    const entries = getRecent();
    expect(entries.map(recentEntryKey)).toEqual(["source", "clip", "book", "other"]);
    expect(entries[0]?.textPreview).toBeUndefined();
    expect(entries[0]?.cacheId).toBe("draft");
    expect(entries[1]?.htmlPreview).toBeUndefined();
    expect(entries[2]?.thumb).toBeUndefined();
    expect(getRecentLastPage("book")).toBe(15);
    expect(entries[3]).toMatchObject({
      kind: "markdown",
      textPreview: "Remember this",
      size: 0,
      pages: 0,
    });
  });

  test("retains local covers and never offers a remote, active or empty image source", () => {
    const jpeg = "data:image/jpeg;base64,/9j/2Q==";
    const png = "data:image/png;base64,iVBORw0KGgo=";
    const covers = [
      "https://localhost/cover.png",
      "/cover.jpg",
      "data:image/svg+xml;base64,PHN2Zy8+",
      "data:image/jpeg;base64,",
      "data:image/jpeg;base64,a?b",
      jpeg,
      png,
    ];
    localStorage.setItem(RECENT_KEY, JSON.stringify(covers.map((thumb, i) => ({
      name: `paper-${i}.pdf`, pages: 5, size: 100, savedAt: 1, thumb,
      cacheId: `book-${i}`,
    }))));
    expect(getRecent().map((entry) => entry.thumb)).toEqual([
      undefined, undefined, undefined, undefined, undefined, jpeg, png,
    ]);
  });

  test("a bad reading position never hides a valid file or changes its kind", () => {
    const names = ["manual", "form.pdf", "a.docx", "page.html"];
    const positions = [-1, 1.5, "2", 0];
    const kinds = [undefined, "pdf", "docx", "html"];
    localStorage.setItem(RECENT_KEY, JSON.stringify(names.map((name, i) => ({
      name, pages: 4, path: name, kind: kinds[i], savedAt: 1, size: 5,
      lastViewedPageIndex: positions[i],
      htmlPreview: name === "page.html" ? "<p>Summary</p>" : undefined,
    }))));
    expect(getRecent().map((entry) => entry.name)).toEqual(names);
    expect(getRecent().map((entry) => entry.kind ?? "pdf")).toEqual([
      "pdf", "pdf", "docx", "html",
    ]);
    expect(names.map(getRecentLastPage)).toEqual([undefined, undefined, undefined, 0]);
    expect(getRecent()[3]?.htmlPreview).toBe("<p>Summary</p>");
  });

  test("reads a damaged index as empty without losing future visits", () => {
    for (const raw of ["null", "{}", "'unfinished", "[1,false,null]"]) {
      localStorage.setItem(RECENT_KEY, raw);
      expect(getRecent()).toEqual([]);
    }
    expect(recordRecent({ name: "report.pdf", pages: 3, size: 15 })).toBe(true);
    expect(getRecent()[0]?.name).toBe("report.pdf");
  });

  test("a temporary read error cannot replace the last good list with a new visit", () => {
    let blocked = false;
    class IntermittentStorage extends MemoryStorage {
      override getItem(key: string): string | null {
        if (blocked) throw new Error("Read unavailable");
        return super.getItem(key);
      }
    }
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: new IntermittentStorage(),
    });
    const paper = { name: "notes.pdf", pages: 12, size: 80, cacheId: "notes" };
    expect(recordRecent(paper)).toBe(true);
    const previous = getRecent()[0];
    if (!previous) throw new Error("Expected the cached PDF");
    blocked = true;
    expect(getRecent()).toEqual([]);
    const next = { ...paper, cacheId: "another" };
    const saved = recordRecent(next);
    const replaced = replaceRecent(previous, next);
    updateRecentLastPage("notes", 7);
    forgetRecent(previous);
    blocked = false;
    expect(getRecent()).toEqual([previous]);
    expect([saved, replaced]).toEqual([false, false]);
    expect(recordRecent(next)).toBe(true);
    expect(getRecent().map(recentEntryKey)).toEqual(["another", "notes"]);
  });

  test("a recovered file takes one slot in the list even if its source changed", () => {
    localStorage.setItem(RECENT_KEY, JSON.stringify([
      { name: "Newer", kind: "future", cacheId: "recovered", size: 5, pages: 0, savedAt: 3 },
      { name: "manual.pdf", savedAt: 2, size: 5, pages: 1, path: "/manual.pdf" },
    ]));
    expect(getRecent().map((entry) => entry.name)).toEqual(["manual.pdf"]);
    expect(recordRecent({
      name: "notes.md", kind: "markdown", size: 52, pages: 0,
      cacheId: "recovered", webFileHandleId: "notes-handle",
    })).toBe(true);
    for (let i = 0; i < 6; i++) {
      recordRecent({ name: `paper-${i}.pdf`, pages: 2, size: 17 });
    }
    expect(getRecent().map(recentEntryKey)).toContain("/manual.pdf");
    expect(getRecent().map(recentEntryKey)).toContain("notes-handle");
  });

  test("getRecentLastPage returns undefined for missing entries", () => {
    expect(getRecentLastPage("/missing.pdf")).toBeUndefined();
  });

  test("updateRecentLastPage writes to an existing entry", () => {
    recordRecent({ name: "doc.pdf", pages: 80, size: 1000, path: "/a/doc.pdf" });
    updateRecentLastPage("/a/doc.pdf", 42);
    expect(getRecentLastPage("/a/doc.pdf")).toBe(42);
  });

  test("updateRecentLastPage no-ops when entry does not exist", () => {
    updateRecentLastPage("/never-recorded.pdf", 5);
    expect(getRecentLastPage("/never-recorded.pdf")).toBeUndefined();
    expect(getRecent()).toEqual([]);
  });

  test("recordRecent carries forward the previous lastViewedPageIndex on re-open", () => {
    recordRecent({ name: "x.pdf", pages: 100, size: 5000, path: "/x.pdf" });
    updateRecentLastPage("/x.pdf", 73);
    // Simulate the user reopening the same file later — recordRecent
    // fires again with no explicit lastViewedPageIndex, but the prior
    // reading position must survive the round-trip.
    recordRecent({ name: "x.pdf", pages: 100, size: 5000, path: "/x.pdf" });
    expect(getRecentLastPage("/x.pdf")).toBe(73);
  });

  test("recordRecent reports when the reopen anchor could not be stored", () => {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: new FailingStorage(),
    });

    expect(
      recordRecent({
        name: "draft.md",
        pages: 0,
        size: 12,
        kind: "markdown",
        cacheId: "working-draft",
      }),
    ).toBe(false);
  });

  test("a closed merged PDF remains a reopenable Landing recent", () => {
    recordRecent({
      name: "paper.pdf",
      pages: 10,
      size: 100,
      hash: "original",
      path: "/papers/paper.pdf",
    });

    expect(
      recordMergedPdfRecent({
        name: "paper.pdf",
        pages: 12,
        size: 120,
        hash: "merged-1",
        cacheId: "merged-cache-1",
      }),
    ).toBe(true);

    // Closing removes the tab, not recents. Landing can therefore reopen the
    // exact merged hash instead of opening the original and missing its draft.
    const merged = getRecent().find((entry) => entry.hash === "merged-1");
    expect(merged?.cacheId).toBe("merged-cache-1");
    expect(canReopenRecent({ entry: merged ?? {}, access: web })).toBe(true);
    expect(getRecent().some((entry) => entry.path === "/papers/paper.pdf")).toBe(
      true,
    );

    // A second merge advances the derived anchor instead of retaining every
    // obsolete whole-PDF cache in the eight-item MRU.
    expect(
      recordMergedPdfRecent(
        {
          name: "paper.pdf",
          pages: 13,
          size: 130,
          hash: "merged-2",
          cacheId: "merged-cache-2",
        },
        "merged-cache-1",
      ),
    ).toBe(true);
    expect(getRecent().some((entry) => entry.cacheId === "merged-cache-1")).toBe(
      false,
    );
    expect(getRecent().some((entry) => entry.cacheId === "merged-cache-2")).toBe(
      true,
    );
  });

  test("a mounted history view observes committed previews and keeps the last successful write", () => {
    class LimitedStorage extends MemoryStorage {
      limit = 210;
      override setItem(key: string, value: string) {
        if (value.length > this.limit) throw new DOMException("Full", "QuotaExceededError");
        super.setItem(key, value);
      }
    }
    const storage = new LimitedStorage();
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });
    const feed = createRecentFeed();
    const stop = feed.subscribe(() => undefined);
    try {
      expect(recordRecent({
        name: "Note.md", pages: 0, kind: "markdown", cacheId: "note",
        size: 810, textPreview: "w".repeat(400), textDirty: true,
      })).toBe(true);
      const first = feed.getSnapshot();
      expect(first?.map(({ entry }) => [entry.name, entry.textPreview])).toEqual([
        ["Note.md", undefined],
      ]);
      storage.limit = 20;
      expect(recordRecent({ name: "Next.pdf", pages: 4, cacheId: "next", size: 123 })).toBe(false);
      expect(feed.getSnapshot()?.map(({ entry }) => entry.name)).toEqual(["Note.md"]);
    } finally {
      stop();
    }
  });

  test("a full index sacrifices optional previews before refusing a local edit", () => {
    class LimitedStorage extends MemoryStorage {
      limit = 600;
      override setItem(key: string, value: string): void {
        if (value.length > this.limit) throw new DOMException("Full", "QuotaExceededError");
        super.setItem(key, value);
      }
    }
    const storage = new LimitedStorage();
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });
    expect(recordRecent({
      name: "source.pdf", pages: 2, size: 42, cacheId: "source",
      thumb: "data:image/jpeg;base64," + "YWFh".repeat(80),
    })).toBe(true);
    expect(recordRecent({
      name: "edit.md", kind: "markdown", size: 402, pages: 0, cacheId: "only-copy",
      textDirty: true, textPreview: "a".repeat(400),
    })).toBe(true);
    expect(getRecent().map(recentEntryKey)).toEqual(["only-copy", "source"]);
    storage.limit = 100;
    expect(recordMergedPdfRecent({
      name: "new.pdf", pages: 3, size: 150, cacheId: "new",
    })).toBe(false);
    expect(getRecent().map(recentEntryKey)).toEqual(["only-copy", "source"]);
  });

  test("recordRecent without a path falls back to name as the key", () => {
    recordRecent({ name: "drag-drop.pdf", pages: 50, size: 100 });
    updateRecentLastPage("drag-drop.pdf", 11);
    expect(getRecentLastPage("drag-drop.pdf")).toBe(11);
    recordRecent({ name: "drag-drop.pdf", pages: 50, size: 100 });
    expect(getRecentLastPage("drag-drop.pdf")).toBe(11);
  });

  test("recordRecent uses a web file handle id before falling back to name", () => {
    recordRecent({
      name: "web.pdf",
      pages: 50,
      size: 100,
      webFileHandleId: "handle-1",
    });
    updateRecentLastPage("handle-1", 11);
    expect(getRecentLastPage("handle-1")).toBe(11);

    recordRecent({
      name: "web.pdf",
      pages: 52,
      size: 120,
      webFileHandleId: "handle-1",
    });

    expect(getRecent()).toHaveLength(1);
    expect(getRecent()[0]?.pages).toBe(52);
    expect(getRecentLastPage("handle-1")).toBe(11);
  });

  test("recentEntryKey prefers path, then web handle, then name", () => {
    expect(
      recentEntryKey({
        name: "x.pdf",
        path: "/x.pdf",
        webFileHandleId: "handle-x",
        cacheId: "cache-x",
      }),
    ).toBe("/x.pdf");
    expect(
      recentEntryKey({
        name: "x.pdf",
        webFileHandleId: "handle-x",
        cacheId: "cache-x",
      }),
    ).toBe("handle-x");
    expect(recentEntryKey({ name: "x.pdf", cacheId: "cache-x" })).toBe(
      "cache-x",
    );
    expect(recentEntryKey({ name: "x.pdf" })).toBe("x.pdf");
  });

  test("a recent needs a readable source on this device", () => {
    const path = { path: "/x.pdf" };
    const handle = { webFileHandleId: "handle-x" };
    expect(canReopenRecent({ entry: path, access: desktop })).toBe(true);
    expect(canReopenRecent({ entry: handle, access: web })).toBe(true);
    expect(canReopenRecent({ entry: handle, access: desktop })).toBe(false);
    expect(canReopenRecent({ entry: handle, access: mobile })).toBe(false);
    expect(canReopenRecent({ entry: path, access: web })).toBe(false);
    for (const access of [web, desktop, mobile]) {
      expect(canReopenRecent({ entry: { cacheId: "copy" }, access })).toBe(true);
      expect(canReopenRecent({ entry: {}, access })).toBe(false);
    }
  });

  test("require the actual copy instead of substituting an available original", () => {
    const fromWeb = { webFileHandleId: "original", cacheId: "edit" };
    const fromDisk = { path: "/notes.md", cacheId: "edit" };
    const originalOnly = { ...desktop, workspaceSourceCache: false };
    const kinds: DocumentKind[] = ["markdown", "html", "docx"];
    for (const kind of kinds) {
      expect(canReopenRecent({ entry: { ...fromWeb, kind }, access: mobile })).toBe(true);
      expect(canReopenRecent({ entry: { ...fromDisk, kind }, access: mobile })).toBe(true);
      expect(canReopenRecent({ entry: { ...fromDisk, kind }, access: originalOnly }))
        .toBe(false);
    }
    expect(canReopenRecent({ entry: fromWeb, access: mobile })).toBe(false);
    expect(canReopenRecent({ entry: { ...fromWeb, kind: "pdf" }, access: mobile }))
      .toBe(false);
    expect(canReopenRecent({ entry: { ...fromWeb, kind: "pdf" }, access: web })).toBe(true);
  });

  test("recentMatchesFile prefers hashes and falls back to name plus size", () => {
    expect(
      recentMatchesFile(
        { name: "same.pdf", size: 100, hash: "hash-a" },
        { name: "renamed.pdf", size: 100, hash: "hash-a" },
      ),
    ).toBe(true);
    expect(
      recentMatchesFile(
        { name: "same.pdf", size: 100, hash: "hash-a" },
        { name: "same.pdf", size: 100, hash: "hash-b" },
      ),
    ).toBe(false);
    expect(
      recentMatchesFile(
        { name: "legacy.pdf", size: 100 },
        { name: "legacy.pdf", size: 100, hash: "hash-c" },
      ),
    ).toBe(true);
    expect(
      recentMatchesFile(
        { name: "legacy.pdf", size: 100 },
        { name: "other.pdf", size: 100 },
      ),
    ).toBe(false);
  });

  test("explicit lastViewedPageIndex on recordRecent overrides the stored value", () => {
    recordRecent({ name: "y.pdf", pages: 100, size: 100, path: "/y.pdf" });
    updateRecentLastPage("/y.pdf", 25);
    recordRecent({
      name: "y.pdf",
      pages: 100,
      size: 100,
      path: "/y.pdf",
      lastViewedPageIndex: 0,
    });
    expect(getRecentLastPage("/y.pdf")).toBe(0);
  });

  test("forgetRecent removes the entry and its saved page", () => {
    recordRecent({ name: "z.pdf", pages: 30, size: 100, path: "/z.pdf" });
    updateRecentLastPage("/z.pdf", 14);
    expect(getRecentLastPage("/z.pdf")).toBe(14);
    const entry = getRecent().find((e) => e.path === "/z.pdf");
    if (!entry) throw new Error("entry expected to exist after recordRecent");
    forgetRecent(entry);
    expect(getRecentLastPage("/z.pdf")).toBeUndefined();
  });

  test("hasRecentEntry checks by the same key used for removal", () => {
    recordRecent({
      name: "web.pdf",
      pages: 30,
      size: 100,
      webFileHandleId: "handle-web",
    });

    expect(
      hasRecentEntry({ name: "web.pdf", webFileHandleId: "handle-web" }),
    ).toBe(true);
    expect(hasRecentEntry({ name: "web.pdf", path: "/missing.pdf" })).toBe(
      false,
    );
  });

  test("replaceRecent re-anchors a stale web handle without duplicating it", () => {
    recordRecent({
      name: "web.pdf",
      pages: 30,
      size: 100,
      webFileHandleId: "old-handle",
      thumb: "data:image/jpeg;base64,old",
    });
    updateRecentLastPage("old-handle", 12);
    const previous = getRecent()[0];
    if (!previous) throw new Error("previous recent entry expected");

    replaceRecent(previous, {
      name: "web.pdf",
      pages: 31,
      size: 120,
      hash: "hash-new",
      webFileHandleId: "new-handle",
    });

    const list = getRecent();
    expect(list).toHaveLength(1);
    expect(recentEntryKey(list[0]!)).toBe("new-handle");
    expect(list[0]?.pages).toBe(31);
    expect(list[0]?.hash).toBe("hash-new");
    expect(list[0]?.thumb).toBe("data:image/jpeg;base64,old");
    expect(getRecentLastPage("new-handle")).toBe(12);
    expect(getRecentLastPage("old-handle")).toBeUndefined();
  });

  test("accepts legacy entries without a saved page", () => {
    // Hand-write a v1-style entry into localStorage.
    localStorage.setItem(
      "shiori:recent:v1",
      JSON.stringify([
        { name: "old.pdf", pages: 10, size: 100, savedAt: 1, path: "/old.pdf" },
      ]),
    );
    const list = getRecent();
    expect(list.length).toBe(1);
    expect(list[0]?.lastViewedPageIndex).toBeUndefined();
    // Updating a legacy entry still works.
    updateRecentLastPage("/old.pdf", 3);
    expect(getRecentLastPage("/old.pdf")).toBe(3);
  });
});
