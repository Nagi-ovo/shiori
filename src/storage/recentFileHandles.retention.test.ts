import "../test/setupDom";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { recordRecent } from "../editor/recentDocs";
import { createWindowProtection } from "./draftProtection";
import {
  __recentFileHandlesTest,
  type WebFileHandle,
  type WebFileHandleDocumentPayload,
} from "./recentFileHandles";
import {
  protectWorkspaceSources,
  WORKSPACE_SOURCE_KEY_PREFIX,
  workspaceSourceUse,
} from "./workspaceSourceReservations";

// A prototype method leaves just cloneable data in fake-indexeddb. These
// checks exercise membership. Read-back of FileSystemFileHandle is in Chrome.
class NoteHandle implements WebFileHandle {
  readonly name: string;

  constructor(name: string) {
    this.name = name;
  }

  async getFile() {
    return new File([this.name], this.name);
  }
}

const { db } = __recentFileHandlesTest;
const historyKey = "shiori:recent:v1";

async function createOlderFiles(count: number) {
  await db.handles.bulkPut(Array.from({ length: count }, (_, index) => {
    const name = index === 1 ? "Receipt.pdf" : `Project ${index}.md`;
    return { id: `old-${index}`, handle: new NoteHandle(name), name, savedAt: index + 1 };
  }));
}

async function pick({
  count,
  open = async () => undefined,
}: {
  count: number;
  open?: (files: WebFileHandleDocumentPayload[]) => Promise<void>;
}) {
  const handles = Array.from({ length: count }, (_, i) => new NoteHandle(`Survey ${i}.md`));
  await __recentFileHandlesTest.pickWebFilesUsing({
    picker: async () => handles,
    request: { kind: "documents", open, onError: (error) => { throw error; } },
  });
}

async function reset() {
  localStorage.removeItem(historyKey);
  await db.handles.clear();
}

describe("the browser's saved file limit", () => {
  beforeEach(reset);
  afterEach(reset);

  test("Save in an open tab survives a new selection and the oldest unused file retires", async () => {
    await createOlderFiles(24);
    const stop = protectWorkspaceSources(() => [
      { source: { type: "webFileHandle", id: "old-0" } },
    ]);
    try {
      await pick({ count: 1 });
      expect(await db.handles.count()).toBe(24);
      expect((await db.handles.get("old-0"))?.name).toBe("Project 0.md");
      expect(await db.handles.get("old-1")).toBeUndefined();
    } finally {
      stop();
    }
  });

  test("the original of a closed edit and a visible PDF stay available for reopen", async () => {
    await createOlderFiles(24);
    recordRecent({
      name: "Project 0.md", kind: "markdown", size: 96, pages: 0,
      webFileHandleId: "old-0", textDirty: true, cacheId: "working",
    });
    recordRecent({
      name: "Receipt.pdf", kind: "pdf", size: 1823, pages: 1, webFileHandleId: "old-1",
    });
    await pick({ count: 2 });
    const remaining = await db.handles.toCollection().primaryKeys();
    expect(remaining).toHaveLength(24);
    expect(remaining).toContain("old-0");
    expect(remaining).toContain("old-1");
    expect(remaining).not.toContain("old-2");
    expect(remaining).not.toContain("old-3");
  });

  test("even a second picker cannot retire a batch that is still opening", async () => {
    await pick({
      count: 25,
      open: async (files) => {
        expect(files).toHaveLength(25);
        await pick({ count: 2 });
        const held = new Set(await db.handles.toCollection().primaryKeys());
        const missing = files.filter((f) => !f.webFileHandleId || !held.has(f.webFileHandleId));
        expect(missing.map((f) => f.name)).toEqual([]);
      },
    });
    expect(await db.handles.count()).toBe(24);
  });

  test("another window sees a selection before the first tab and through the last one", async () => {
    const observer = createWindowProtection(WORKSPACE_SOURCE_KEY_PREFIX);
    const tabs: { source: { type: "webFileHandle"; id: string } }[] = [];
    const stop = protectWorkspaceSources(() => tabs);
    try {
      await pick({
        count: 25,
        open: async (files) => {
          for (const file of files) {
            const id = file.webFileHandleId;
            if (!id) throw new Error("Picked a document without its original");
            expect(workspaceSourceUse({ webFileHandleId: id })).toBe("here");
            expect(workspaceSourceUse({ cacheId: id })).toBe("unused");
            expect(observer.isDraftOpen(`web:${id}`)).toBe(true);
            tabs.push({ source: { type: "webFileHandle", id } });
          }
        },
      });
      const published = new Set(observer.otherWindowIds());
      expect(tabs).toHaveLength(25);
      for (const tab of tabs) expect(published.has(`web:${tab.source.id}`)).toBe(true);
      expect(await db.handles.count()).toBe(25);
      const first = tabs.shift();
      await pick({ count: 1 });
      expect(await db.handles.count()).toBe(24);
      if (!first) throw new Error("Expected an open file to close");
      expect(observer.isDraftOpen(`web:${first.source.id}`)).toBe(false);
      expect(await db.handles.get(first.source.id)).toBeUndefined();
    } finally {
      stop();
    }
    for (const tab of tabs) expect(observer.isDraftOpen(`web:${tab.source.id}`)).toBe(false);
  });

  test("the oldest file can be in another window while the local workspace is empty", async () => {
    await createOlderFiles(24);
    const foreign = createWindowProtection(WORKSPACE_SOURCE_KEY_PREFIX);
    const close = foreign.protectOpenDrafts(() => ["web:old-0", "old-1"]);
    try {
      await pick({ count: 1 });
      expect(await db.handles.get("old-0")).toBeDefined();
      expect(await db.handles.get("old-1")).toBeUndefined();
    } finally {
      close();
    }
    await pick({ count: 1 });
    expect(await db.handles.get("old-0")).toBeUndefined();
  });

  test("unsupported files can be reported without retaining their browser access", async () => {
    const selected: WebFileHandleDocumentPayload[] = [];
    await __recentFileHandlesTest.pickWebFilesUsing({
      picker: async () => [new NoteHandle("image.raw"), new NoteHandle("brief.md")],
      request: {
        kind: "documents",
        open: async (files) => { selected.push(...files); },
        onError: (error) => { throw error; },
      },
    });
    expect(selected.map((file) => file.name)).toEqual(["image.raw", "brief.md"]);
    expect(selected[0]?.webFileHandleId).toBeUndefined();
    expect(selected[1]?.webFileHandleId).toBeDefined();
    expect(await db.handles.count()).toBe(1);
  });

  const singleKinds: ("pdf" | "document")[] = ["pdf", "document"];
  test.each(singleKinds)("a single %s pick retains its link until intake settles", async (kind) => {
    await createOlderFiles(24);
    const accepted: string[] = [];
    await __recentFileHandlesTest.pickWebFilesUsing({
      picker: async (options) => options?.multiple ? [] : [new NoteHandle("Brief.pdf")],
      request: {
        kind,
        open: async (file) => {
          const id = file.webFileHandleId;
          if (!id) throw new Error("Picked a document without its original");
          expect(workspaceSourceUse(file)).toBe("here");
          expect((await db.handles.get(id))?.name).toBe("Brief.pdf");
          accepted.push(id);
        },
      },
    });
    expect(accepted).toHaveLength(1);
    expect(workspaceSourceUse({ webFileHandleId: accepted[0] })).toBe("unused");
    expect(await db.handles.count()).toBe(24);
  });

  test("canceling a selection does not open an empty batch or disturb saved files", async () => {
    await createOlderFiles(25);
    const opened: string[] = [];
    await __recentFileHandlesTest.pickWebFilesUsing({
      picker: async () => { throw new DOMException("Canceled", "AbortError"); },
      request: {
        kind: "documents",
        open: async () => { opened.push("opened"); },
        onError: (error) => { throw error; },
      },
    });
    expect(opened).toEqual([]);
    expect(await db.handles.count()).toBe(25);
  });

  test("failed cleanup cannot turn a successful open into a failed one", async () => {
    await createOlderFiles(24);
    const unavailable = () => { throw new Error("Cannot remove expired grant"); };
    const opened: WebFileHandleDocumentPayload[] = [];
    db.handles.hook("deleting", unavailable);
    try {
      await pick({ count: 1, open: async (files) => { opened.push(...files); } });
      expect(opened[0]?.webFileHandleId).toBeDefined();
      expect(await db.handles.count()).toBe(25);
    } finally {
      db.handles.hook("deleting").unsubscribe(unavailable);
    }
    await pick({ count: 1 });
    expect(await db.handles.count()).toBe(24);
  });

  test("a canceled handoff releases its claims even when opening throws", async () => {
    await expect(pick({
      count: 26,
      open: async () => {
        expect(await db.handles.count()).toBe(26);
        throw new Error("Intake failed");
      },
    })).rejects.toThrow("Intake failed");
    expect(await db.handles.count()).toBe(24);
  });

  test("retry after an unreadable index, without discarding the earlier original", async () => {
    await createOlderFiles(24);
    localStorage.setItem(historyKey, "incomplete");
    await pick({ count: 1 });
    expect(await db.handles.count()).toBe(25);
    localStorage.removeItem(historyKey);
    recordRecent({
      name: "Project 0.md", kind: "markdown", pages: 0, size: 34, webFileHandleId: "old-0",
    });
    await pick({ count: 1 });
    expect(await db.handles.count()).toBe(24);
    expect((await db.handles.get("old-0"))?.name).toBe("Project 0.md");
    expect(await db.handles.get("old-1")).toBeUndefined();
  });
});
