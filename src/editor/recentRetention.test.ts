import "../test/setupDom";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  attachRecentThumb,
  forgetRecent,
  getRecent,
  recentSourceIds,
  recentEntryKey,
  recordMergedPdfRecent,
  recordRecent,
  updateRecentLastPage,
} from "./recentDocs";

const key = "shiori:recent:v1";
const jpeg = "data:image/jpeg;base64,/9j/2Q==";
const merge = {
  name: "paper.pdf", size: 105, pages: 13, cacheId: "insert", hash: "combined",
};

function browseOtherFiles() {
  for (let n = 1; n <= 9; n++) {
    expect(recordRecent({
      name: `file-${n}.pdf`, pages: 10, size: 98, cacheId: `upload-${n}`, thumb: jpeg,
    })).toBe(true);
  }
}

describe("local work in recent history", () => {
  beforeEach(() => { localStorage.removeItem(key); });
  afterEach(() => { localStorage.removeItem(key); });

  test("a reopened merge keeps its source and place alongside eight later files", () => {
    expect(recordMergedPdfRecent(merge)).toBe(true);
    // Opening the result again records just the facts from the PDF.
    expect(recordRecent(merge)).toBe(true);
    updateRecentLastPage(merge.cacheId, 4);
    browseOtherFiles();
    attachRecentThumb(merge.cacheId, jpeg);

    const entries = getRecent();
    expect(entries.map(recentEntryKey)).toEqual([
      "upload-9", "upload-8", "upload-7", "upload-6", "upload-5", "upload-4",
      "upload-3", "upload-2", "insert",
    ]);
    expect(entries.at(-1)).toMatchObject({ ...merge, lastViewedPageIndex: 4 });
    expect(recentSourceIds("cacheId")?.has("insert")).toBe(true);
    expect(recentSourceIds("cacheId")?.has("upload-1")).toBe(false);
    expect(entries.filter((entry) => entry.thumb).length).toBeLessThanOrEqual(8);
  });

  test("another insertion replaces the retained copy, which can still be removed", () => {
    recordMergedPdfRecent(merge);
    browseOtherFiles();
    const next = { ...merge, cacheId: "another", hash: "after", pages: 15 };
    expect(recordMergedPdfRecent(next, merge.cacheId)).toBe(true);
    browseOtherFiles();
    expect(recentSourceIds("cacheId")?.has(merge.cacheId)).toBe(false);
    const edited = getRecent().find((entry) => entry.cacheId === next.cacheId);
    if (!edited) throw new Error("Modified paper missing from Home");
    forgetRecent(edited);
    expect(recentSourceIds("cacheId")?.has(next.cacheId)).toBe(false);
    expect(getRecent()).toHaveLength(8);
  });

  test("more than eight edits do not push out other edits or duplicate previews", () => {
    for (let n = 0; n < 11; n++) {
      recordRecent({
        name: "same.md", pages: 0, kind: "markdown", size: 90,
        cacheId: `edit-${n}`, textDirty: true, textPreview: `Local edit ${n}`,
      });
    }
    const edits = getRecent();
    expect(edits).toHaveLength(11);
    expect(edits.filter((entry) => entry.textPreview).length).toBeLessThanOrEqual(8);
    browseOtherFiles();
    expect(getRecent().slice(8).map(recentEntryKey)).toEqual(edits.map(recentEntryKey));
  });

  test("a legacy working copy outlives ordinary uploads with the same name", () => {
    localStorage.setItem(key, JSON.stringify([
      { name: "a.html", kind: "html", webFileHandleId: "file", cacheId: "unsure" },
      { name: "a.html", kind: "html", cacheId: "upload" },
      { name: "a.html", kind: "html", cacheId: "other", textDirty: "true" },
      { name: "a.html", kind: "html", path: "/a.html", cacheId: "saved", textDirty: false },
    ]));
    browseOtherFiles();
    expect(getRecent().slice(8).map(recentEntryKey)).toEqual(["file"]);
    expect(recentSourceIds("cacheId")?.has("unsure")).toBe(true);
  });

  test("removing a shortcut cannot discard a later working copy under the same key", () => {
    for (const identity of [{ path: "/papers/notes.md" }, { webFileHandleId: "picked" }]) {
      localStorage.removeItem(key);
      const file = {
        ...identity, name: "notes.md", size: 80, pages: 0, cacheId: "old", hash: "read",
      };
      recordRecent(file);
      const old = getRecent()[0];
      if (!old) throw new Error("Missing recent document");
      recordRecent({ ...file, textDirty: true, cacheId: "next", hash: "edit" });
      forgetRecent(old);
      expect(getRecent().map((row) => row.cacheId)).toEqual(["next"]);
    }
  });

  test("declining a stale removal also protects a new revision of the same cache", () => {
    recordMergedPdfRecent(merge);
    const old = getRecent()[0];
    if (!old) throw new Error("Missing merged document");
    recordMergedPdfRecent({ ...merge, hash: "new-merge", pages: 18 });
    forgetRecent(old);
    expect(getRecent()[0]?.hash).toBe("new-merge");
  });

  test("a late cover update does not cancel an intentional removal", () => {
    recordMergedPdfRecent(merge);
    const before = getRecent()[0];
    if (!before) throw new Error("Missing merged document");
    attachRecentThumb(merge.cacheId, jpeg);
    forgetRecent(before);
    expect(getRecent()).toEqual([]);
  });
});
