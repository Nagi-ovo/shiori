import "../../test/setupDom";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { fakeClock } from "../../test/fakeClock";
import Dexie from "dexie";
import {
  IDBKeyRange as FakeIDBKeyRange,
  indexedDB as fakeIndexedDB,
} from "fake-indexeddb";
import { useLayoutEffect, useState } from "react";
import type { WorkspaceTabMeta } from "../../storage/workspace";
import type { WorkspaceRuntimeTab } from "../../workspace/types";

Dexie.dependencies.indexedDB = fakeIndexedDB as unknown as IDBFactory;
Dexie.dependencies.IDBKeyRange = FakeIDBKeyRange as unknown as typeof IDBKeyRange;
// Loaded after the fake is wired: Dexie binds its IndexedDB at construction.
const workspace = await import("../../storage/workspace");
const { loadWorkspaceState } = workspace;
const { createWorkspaceStore } = await import("../../workspace/workspaceStore");
const { createPdfEditorStore } = await import("../../editor/store/store");
const { useWorkspacePersistence } = await import("./useWorkspacePersistence");
const { createDraftProtection } = await import("../../storage/draftProtection");
const { draftIdFor } = await import("../../storage/draftIdentity");
const {
  WORKSPACE_SOURCE_KEY_PREFIX,
  workspaceSourceUse,
  workspaceSourcesOfOtherWindows,
} = await import("../../storage/workspaceSourceReservations");

/** Another browser window of the app, publishing the cache rows it holds. */
function otherWindowSources(sessionId: string) {
  return createDraftProtection({
    storage: () => localStorage,
    now: Date.now,
    setTimeout: () => 0,
    clearTimeout: () => undefined,
    target: null,
    sessionId,
    locks: null,
    keyPrefix: WORKSPACE_SOURCE_KEY_PREFIX,
  });
}

const baseTab: WorkspaceTabMeta = {
  id: "tab-a",
  kind: "markdown",
  title: "notes.md",
  size: 10,
  source: { type: "path", path: "/tmp/notes.md" },
  updatedAt: 1,
};

function Harness({ tabs }: { tabs: WorkspaceTabMeta[] }) {
  const [store] = useState(() => createWorkspaceStore({ tabs: [], activeTabId: null, folderPaths: [] }));
  const [editor] = useState(() => createPdfEditorStore());
  useLayoutEffect(() => {
    store.setState({
      tabs: tabs.map((tab): WorkspaceRuntimeTab => ({ ...tab, status: "loaded" })),
      activeTabId: tabs[0]?.id ?? null,
    });
  }, [store, tabs]);
  useWorkspacePersistence({ workspace: store, editor });
  return null;
}

// Advance the debounce deterministically, then await the real IndexedDB
// work it started. A timer firing does not mean an eviction has finished.
function persistenceClock() {
  const clock = fakeClock();
  const { setTimeout, clearTimeout } = window;
  const sweeps = spyOn(workspace, "cleanupWorkspaceSources");
  Object.assign(window, { setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout });
  return {
    advance: (ms: number) => act(async () => {
      clock.advance(ms);
      await Promise.all(sweeps.mock.results.map(result => result.value));
    }),
    restore() {
      sweeps.mockRestore();
      Object.assign(window, { setTimeout, clearTimeout });
    },
  };
}

describe("workspace persistence scheduling", () => {
  let time: ReturnType<typeof persistenceClock>;
  beforeEach(() => {
    localStorage.clear();
    time = persistenceClock();
  });
  afterEach(() => {
    try {
      cleanup();
    } finally {
      time.restore();
    }
  });

  test("coalesces rapid tab updates into the latest metadata write", async () => {
    const view = render(<Harness tabs={[baseTab]} />);
    view.rerender(<Harness tabs={[{ ...baseTab, updatedAt: 2 }]} />);
    view.rerender(<Harness tabs={[{ ...baseTab, updatedAt: 3 }]} />);

    expect(loadWorkspaceState().tabs).toHaveLength(0);
    await time.advance(300);
    expect(loadWorkspaceState().tabs[0]?.updatedAt).toBe(3);
  });

  test("flushes the latest metadata when the app unmounts", () => {
    const view = render(<Harness tabs={[{ ...baseTab, updatedAt: 9 }]} />);
    view.unmount();
    expect(loadWorkspaceState().tabs[0]?.updatedAt).toBe(9);
  });

  test("keeps the cache row of a document still opening when another tab arms the sweep", async () => {
    // A dropped or mobile-picked PDF gets its cache row before parsing; its
    // tab appears only once the open finishes (or a password is entered).
    const { getWorkspaceSource } = await import("../../storage/workspace");
    const { ensureWorkspaceSource } = await import("../workspaceStorage");
    const opening = await ensureWorkspaceSource({
      kind: "pdf",
      name: "second.pdf",
      size: 4,
      bytes: new Uint8Array([0x25, 0x50, 0x44, 0x46]),
    });
    const cacheId = opening.cacheId!;
    const view = render(<Harness tabs={[baseTab]} />);
    await time.advance(1100);
    expect(await getWorkspaceSource(cacheId)).toBeDefined();

    // Once the finished tab references the row, the reservation is spent:
    // closing that tab lets the next sweep reclaim it.
    const opened: WorkspaceTabMeta = {
      ...baseTab,
      id: "tab-b",
      kind: "pdf",
      title: "second.pdf",
      source: { type: "cache", id: cacheId },
    };
    view.rerender(<Harness tabs={[baseTab, opened]} />);
    await time.advance(1100);
    view.rerender(<Harness tabs={[baseTab]} />);
    await time.advance(1100);
    expect(await getWorkspaceSource(cacheId)).toBeUndefined();
    view.unmount();
  });

  test("keeps the cache row another window is still opening or has open", async () => {
    // Window A dropped an encrypted PDF and waits on its password prompt;
    // this window's sweep must not take the row A's tab will point at.
    const { getWorkspaceSource, putWorkspaceSource } = await import("../../storage/workspace");
    const pending = await putWorkspaceSource(
      { kind: "pdf", name: "locked.pdf", size: 4, bytes: new Uint8Array(4) },
      new Set(),
    );
    const windowA = otherWindowSources("window-a");
    const releaseA = windowA.protectOpenDrafts(() => [pending]);
    const view = render(<Harness tabs={[baseTab]} />);
    try {
      await time.advance(1100);
      expect(await getWorkspaceSource(pending)).toBeDefined();

      // Once A closes, the next sweep here reclaims it.
      releaseA();
      // A tab-set change arms the next sweep.
      const another: WorkspaceTabMeta = {
        ...baseTab,
        id: "tab-c",
        source: { type: "cache", id: "another-row" },
      };
      view.rerender(<Harness tabs={[baseTab, another]} />);
      await time.advance(1100);
      expect(await getWorkspaceSource(pending)).toBeUndefined();
    } finally {
      releaseA();
      view.unmount();
    }
  });

  test("the sweep keeps a row another window reserves while it runs", async () => {
    // The sweep deletes orphans, then evicts down to the cap. Window B's drop
    // lands in between; the eviction must see B's reservation.
    const { __workspaceTest, getWorkspaceSource, putWorkspaceSource } = await import(
      "../../storage/workspace"
    );
    const row = (id: string, savedAt: number) => ({
      id, kind: "pdf" as const, name: `${id}.pdf`, size: 20, bytes: new Uint8Array(20), savedAt,
    });
    await putWorkspaceSource(row("orphan-row", 1));
    await putWorkspaceSource(row("held-row", 3));
    __workspaceTest.setSourceCapBytes(30);
    let heldByB: string[] = [];
    const windowB = otherWindowSources("window-b");
    const closeB = windowB.protectOpenDrafts(() => heldByB);
    const { sources } = __workspaceTest.db;
    const bulkDelete = sources.bulkDelete;
    sources.bulkDelete = (keys) =>
      bulkDelete.call(sources, keys).then(async () => {
        heldByB = ["row-b"];
        windowB.republishOpenDrafts();
        await sources.put(row("row-b", 2));
      });
    const held: WorkspaceTabMeta = { ...baseTab, kind: "pdf", source: { type: "cache", id: "held-row" } };
    const view = render(<Harness tabs={[held]} />);
    try {
      await time.advance(1100);
      expect(await getWorkspaceSource("orphan-row")).toBeUndefined();
      expect(await getWorkspaceSource("row-b")).toBeDefined();
    } finally {
      sources.bulkDelete = bulkDelete;
      __workspaceTest.setSourceCapBytes(undefined);
      closeB();
      view.unmount();
      await __workspaceTest.reset();
    }
  });

  test("open web handles follow tab ownership independently of local edits", () => {
    const original = {
      ...baseTab,
      source: { type: "webFileHandle", id: "file" },
    } satisfies WorkspaceTabMeta;
    const other = otherWindowSources("window-b");
    // Other in-flight opens can hold cache reservations in the same session.
    const view = render(<Harness tabs={[]} />);
    const pending = new Set(other.otherWindowIds());
    view.rerender(<Harness tabs={[original]} />);
    expect(workspaceSourceUse({ webFileHandleId: "file" })).toBe("here");
    expect(workspaceSourceUse({ cacheId: "file" })).toBe("unused");
    // A second app sees the publication even before the reader edits a file.
    const live = other.otherWindowIds().filter((id) => !pending.has(id));
    view.rerender(<Harness tabs={[{ ...original, workingCopyCacheId: "edit" }]} />);
    expect(workspaceSourceUse({ cacheId: "edit" })).toBe("here");
    view.rerender(<Harness tabs={[]} />);
    expect(workspaceSourceUse({ webFileHandleId: "file" })).toBe("unused");
    const stop = other.protectOpenDrafts(() => live);
    try {
      expect(workspaceSourceUse({ webFileHandleId: "file" })).toBe("elsewhere");
      expect(workspaceSourcesOfOtherWindows()).toEqual([]);
    } finally {
      stop();
    }
    expect(workspaceSourceUse({ webFileHandleId: "file" })).toBe("unused");
  });

  test("this window's still-opening and open cache rows are protected in other windows", async () => {
    const { ensureWorkspaceSource } = await import("../workspaceStorage");
    const windowB = otherWindowSources("window-b");
    const cached: WorkspaceTabMeta = {
      ...baseTab,
      id: "tab-cached",
      kind: "pdf",
      source: { type: "cache", id: "cached-row" },
    };
    const view = render(<Harness tabs={[cached]} />);
    try {
      expect(windowB.otherWindowIds()).toContain("cached-row");
      const opening = await ensureWorkspaceSource({
        kind: "pdf",
        name: "dropped.pdf",
        size: 4,
        bytes: new Uint8Array([0x25, 0x50, 0x44, 0x46]),
      });
      expect(windowB.otherWindowIds()).toContain(opening.cacheId!);
      view.rerender(<Harness tabs={[]} />);
      expect(windowB.otherWindowIds()).not.toContain("cached-row");
    } finally {
      view.unmount();
    }
  });

  test("never evicts the draft of a document open in a tab", async () => {
    // A tab that stays resident has no suspended-session copy: its draft is
    // the only durable record of its annotations across a restart.
    const { default: drafts, __draftsTest } = await import("../../storage/drafts");
    await __draftsTest.reset();
    const draft = (id: string, lastTouched: number) => ({
      id,
      fileName: `${id}.pdf`,
      fileSize: 1000,
      pdfBytes: new Uint8Array(1000),
      model: { pages: [], overlays: [] },
      lastTouched,
    });
    const openTab: WorkspaceTabMeta = {
      ...baseTab,
      id: "tab-pinned",
      kind: "pdf",
      title: "pinned.pdf",
      source: { type: "path", path: "/tmp/pinned.pdf" },
      hash: "pinned",
      pinned: true,
    };
    // A path tab's draft is keyed by its bytes and its path.
    const pinned = draftIdFor("pinned", openTab.source);
    const view = render(<Harness tabs={[openTab]} />);
    __draftsTest.setQuotaCapBytes(3500);
    try {
      await drafts.put(draft(pinned, 1));
      await drafts.put(draft("other-a", 2));
      await drafts.put(draft("other-b", 3));
      expect((await drafts.list()).map((row) => row.id).sort()).toEqual([
        "other-b",
        pinned,
      ]);

      // The startup sweep runs beside the restore; it must honour open tabs too.
      __draftsTest.setQuotaCapBytes(2000);
      await drafts.cleanup();
      expect((await drafts.list()).map((row) => row.id)).toEqual([pinned]);
    } finally {
      __draftsTest.setQuotaCapBytes(undefined);
      view.unmount();
      await __draftsTest.reset();
    }
  });

  test("a document opened in a tab is protected in other windows at once", () => {
    // Another window's autosave can run its quota sweep any moment after this
    // window opens an old annotated PDF, long before the next heartbeat.
    const otherWindow = createDraftProtection({
      storage: () => localStorage,
      now: Date.now,
      setTimeout: () => 0,
      clearTimeout: () => undefined,
      target: null,
      sessionId: "other-window",
      locks: null,
    });
    const view = render(<Harness tabs={[]} />);
    const fresh = draftIdFor("fresh", baseTab.source);
    try {
      view.rerender(<Harness tabs={[{ ...baseTab, kind: "pdf", hash: "fresh" }]} />);
      expect(otherWindow.isDraftProtected(fresh)).toBe(true);
      // It holds its own draft, not the bytes' hash-only one.
      expect(otherWindow.isDraftOpen("fresh")).toBe(false);
      view.rerender(<Harness tabs={[]} />);
      expect(otherWindow.isDraftProtected(fresh)).toBe(false);
    } finally {
      view.unmount();
    }
  });
});
