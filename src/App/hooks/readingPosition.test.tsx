import "../../test/buildGlobals";
import "../../test/setupDom";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { StrictMode } from "react";
import {
  forgetRecent,
  getRecent,
  getRecentLastPage,
  recentEntryKey,
  recordRecent,
  replaceRecent,
  updateRecentLastPage,
} from "../../editor/recentDocs";
import { useAppStore, type PdfEditorStoreApi } from "../../editor/store/store";
import { loadWorkspaceState } from "../../storage/workspace";
import { fakeClock } from "../../test/fakeClock";
import { openPdf } from "../../workspace/intake/openPdf";
import { bytes, fakePorts, workspace } from "../../workspace/intake/testing";
import type { PdfOpenInput, PdfOpenOptions } from "../../workspace/intake/types";
import { defaultPdfView, pdfViewFromStore } from "../../workspace/pdfView";
import type { WorkspaceStore } from "../../workspace/workspaceStore";
import { useWorkspacePersistence } from "./useWorkspacePersistence";

type SessionProps = { store: WorkspaceStore; editor: PdfEditorStoreApi; onSaveError?: () => void };

function Session({ store, editor, onSaveError }: SessionProps) {
  useWorkspacePersistence({ workspace: store, editor, onSaveError });
  return null;
}

function report(cacheId: string): PdfOpenInput {
  return { name: "report.pdf", size: 4, bytes: bytes(1, 2, 3, 4), cacheId };
}

async function open({
  file = report("first"),
  store = workspace(),
  options = {},
}: {
  file?: PdfOpenInput;
  store?: WorkspaceStore;
  options?: PdfOpenOptions;
} = {}) {
  const { ports, editors } = fakePorts(store);
  ports.recents.record = recordRecent;
  ports.recents.replace = replaceRecent;
  ports.recents.lastPage = getRecentLastPage;
  await openPdf(file, options, ports);
  const id = store.getState().activeTabId;
  const editor = id && editors.get(id);
  if (!id || !editor) throw new Error("No active PDF");
  const [first, last] = editor.getState().model.pages;
  if (!first || !last) throw new Error("Missing report pages");
  const select = (page: string) => editor.getState().setActivePage(page);
  return { store, editor, id, first: first.id, last: last.id, select };
}

const leave = () => window.dispatchEvent(new Event("pagehide"));
const stored = () => loadWorkspaceState().tabs[0]?.pdfView;
const tick = window.setTimeout;
const cancel = window.clearTimeout;

describe("PDF reading position", () => {
  let clock: ReturnType<typeof fakeClock>;
  beforeEach(() => {
    localStorage.clear();
    clock = fakeClock();
    Object.assign(window, { setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout });
  });
  afterEach(() => {
    cleanup();
    Object.assign(window, { setTimeout: tick, clearTimeout: cancel });
    localStorage.clear();
  });

  test("a fast close keeps the last page without resurrecting the tab", async () => {
    const a = await open();
    render(<Session {...a} />);
    act(() => a.select(a.last));
    act(() => a.store.setState({ tabs: [], activeTabId: null }));
    expect(getRecentLastPage("first")).toBe(1);
    act(() => { leave() });
    expect(loadWorkspaceState().tabs).toHaveLength(0);
  });

  test("pagehide writes the visible page, zoom and last folder in the same turn", async () => {
    const a = await open();
    render(<Session {...a} />);
    act(() => {
      a.select(a.last);
      a.editor.getState().setScale(1.75);
      a.editor.getState().setShowThumbs(false);
      a.editor.getState().setReaderMode(true);
      a.editor.getState().setCollapsedNoteIds(["note"]);
      a.editor.getState().setCollapsedCalloutIds(["callout"]);
      a.store.getState().mountFolder("/docs");
      leave();
    });
    expect(stored()).toEqual(pdfViewFromStore(a.editor));
    expect(stored()?.pageIndex).toBe(1);
    expect(stored()?.scale).toBe(1.75);
    expect(loadWorkspaceState().folderPaths).toEqual(["/docs"]);
    expect(getRecentLastPage("first")).toBe(1);
  });

  test("backgrounding the app saves the page before suspension", async () => {
    const a = await open();
    render(<Session {...a} />);
    const before = Object.getOwnPropertyDescriptor(document, "visibilityState");
    try {
      Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
      act(() => {
        a.select(a.last);
        document.dispatchEvent(new Event("visibilitychange"));
      });
      expect(stored()?.pageIndex).toBe(1);
      expect(getRecentLastPage("first")).toBe(1);
    } finally {
      if (before) Object.defineProperty(document, "visibilityState", before);
      else Reflect.deleteProperty(document, "visibilityState");
    }
  });

  test("the last turn wins after a burst, including a return to the cover", async () => {
    const a = await open();
    render(<Session {...a} />);
    act(() => {
      a.select(a.last);
      a.select(a.first);
      a.select(a.last);
      clock.advance(100);
    });
    expect(getRecentLastPage("first") ?? 0).toBe(0);
    act(() => clock.advance(600));
    expect(getRecentLastPage("first")).toBe(1);
    act(() => a.select(a.first));
    cleanup();
    expect(getRecentLastPage("first")).toBe(0);
    expect(stored()?.pageIndex).toBe(0);
  });

  test("an untouched reader never resets another window's newer position", async () => {
    const a = await open();
    const view = render(<StrictMode><Session {...a} /></StrictMode>);
    updateRecentLastPage("first", 1);
    act(() => {
      a.editor.getState().setScale(2);
      clock.advance(650);
    });
    view.unmount();
    a.select(a.last);
    a.select(a.first);
    clock.advance(700);
    expect(getRecentLastPage("first")).toBe(1);
    expect(stored()?.scale).toBe(2);
  });

  test("invalid transient selections cannot replace the last visible page", async () => {
    const a = await open();
    render(<Session {...a} />);
    act(() => {
      a.select(a.last);
      a.select("no-such-page");
      leave();
    });
    expect(getRecentLastPage("first")).toBe(1);
    expect(stored()?.pageIndex).toBe(1);
  });

  test("reordering a page updates its position even when its id stays active", async () => {
    const a = await open();
    render(<Session {...a} />);
    act(() => {
      a.editor.setState(({ model }) => ({ model: { ...model, pages: [...model.pages].reverse() } }));
      leave();
    });
    expect(getRecentLastPage("first")).toBe(1);
    expect(stored()?.pageIndex).toBe(1);
  });

  test("closing an inactive tab cannot transfer its last page to a same-name report", async () => {
    const a = await open();
    const view = render(<Session {...a} />);
    act(() => a.select(a.last));
    const active = await act(() => open({ store: a.store, file: report("second") }));
    view.rerender(<Session {...active} />);
    act(() => {
      a.store.setState(({ tabs }) => ({ tabs: tabs.filter((tab) => tab.id !== a.id) }));
      a.select(a.first);
      active.editor.getState().setScale(1.5);
      leave();
    });
    expect(getRecentLastPage("first")).toBe(1);
    expect(getRecentLastPage("second") ?? 0).toBe(0);
    expect(loadWorkspaceState().activeTabId).toBe(active.id);
    expect(stored()?.pageIndex).toBe(0);
    expect(stored()?.scale).toBe(1.5);
  });

  test("a replaced source never receives the outgoing view", async () => {
    const a = await open();
    render(<Session {...a} />);
    act(() => {
      a.select(a.last);
      a.store.getState().updateTab(a.id, (tab) => ({
        ...tab, source: { type: "cache", id: "merged" }, pdfView: defaultPdfView(),
      }));
      leave();
    });
    expect(stored()?.pageIndex).toBe(0);
    expect(getRecentLastPage("merged")).toBeUndefined();
  });

  test("a pending page cannot bring a forgotten recent back", async () => {
    const a = await open();
    render(<Session {...a} />);
    const [row] = getRecent();
    if (!row) throw new Error("Report missing");
    act(() => {
      a.select(a.last);
      forgetRecent(row);
      leave();
    });
    expect(getRecent()).toEqual([]);
    expect(stored()?.pageIndex).toBe(1);
  });


  test("a storage failure is reported once until a successful flush", async () => {
    const a = await open();
    let failures = 0;
    const view = render(<Session {...a} onSaveError={() => { failures++ }} />);
    const storage = localStorage;
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    if (!descriptor) throw new Error("Expected local storage");
    let full = true;
    const failWrites = {
      getItem: (key) => storage.getItem(key),
      removeItem: (key) => storage.removeItem(key),
      setItem(key, value) {
        if (full && key === "shiori:workspace:v1") throw new Error("Storage full");
        storage.setItem(key, value);
      },
    } satisfies Pick<Storage, "getItem" | "setItem" | "removeItem">;
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: failWrites });
    try {
      act(() => { leave(); leave() });
      expect(failures).toBe(1);
      full = false;
      act(() => { leave() });
      expect(loadWorkspaceState().activeTabId).toBe(a.id);
      full = true;
      act(() => { leave() });
      expect(failures).toBe(2);
    } finally {
      Object.defineProperty(globalThis, "localStorage", descriptor);
      view.unmount();
    }
  });

  test("native paths and browser handles use their own last page", async () => {
    const info = { name: "report.pdf", size: 4, bytes: bytes(1, 2, 3, 4) };
    for (const file of [{ ...info, path: "/docs/report.pdf" }, { ...info, webFileHandleId: "file-id" }]) {
      const a = await open({ file });
      const view = render(<Session {...a} />);
      act(() => a.select(a.last));
      view.unmount();
      expect(getRecentLastPage(recentEntryKey(file))).toBe(1);
    }
  });

  test("the latest page wins over an earlier Home snapshot of the same cached PDF", async () => {
    const before = { ...report("first"), pages: 2, savedAt: 1, lastViewedPageIndex: 0 };
    recordRecent(before);
    updateRecentLastPage("first", 1);
    const a = await open({ file: { ...report("first"), replaceRecentEntry: before } });
    expect(a.editor.getState().activePageId).toBe(a.last);
    const reset = await open({
      file: { ...report("first"), replaceRecentEntry: before },
      options: { pdfView: defaultPdfView() },
    });
    expect(reset.editor.getState().activePageId).toBe(reset.first);
  });

  test("a replacement handle keeps the position of the file being reauthorized", async () => {
    const file = { name: "report.pdf", size: 4, bytes: bytes(1, 2, 3, 4), webFileHandleId: "new" };
    recordRecent({ ...file, pages: 2, lastViewedPageIndex: 0 });
    const a = await open({
      file: { ...file, replaceRecentEntry: {
        name: file.name, pages: 2, size: 4, savedAt: 1, webFileHandleId: "lost", lastViewedPageIndex: 1,
      } },
    });
    expect(a.editor.getState().activePageId).toBe(a.last);
  });

  test("saving the view includes rail changes even with an idle editor", async () => {
    const a = await open();
    const { showRail, railTab } = useAppStore.getState();
    const view = render(<Session {...a} />);
    try {
      act(() => {
        useAppStore.getState().setShowRail(!showRail);
        useAppStore.getState().setRailTab("outline");
        leave();
      });
      expect(stored()?.showRail).toBe(!showRail);
      expect(stored()?.railTab).toBe("outline");
    } finally {
      view.unmount();
      useAppStore.setState({ showRail, railTab });
    }
  });
});
