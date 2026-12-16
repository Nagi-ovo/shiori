import "../../test/setupDom";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import i18n from "../../i18n";
import { TestLanding } from "../../test/TestLanding";
import { defaultPdfView } from "../../workspace/pdfView";
import type { WorkspaceRuntimeTab } from "../../workspace/types";
import { createWorkspaceStore } from "../../workspace/workspaceStore";
import {
  getRecent,
  recordMergedPdfRecent,
  recordRecent,
  updateRecentLastPage,
  type RecentEntry,
} from "../recentDocs";

const report = {
  id: "report",
  kind: "pdf",
  title: "Report.pdf",
  size: 140,
  source: { type: "cache", id: "paper" },
  status: "suspended",
  pdfView: { ...defaultPdfView(), pageIndex: 6 },
  updatedAt: 41,
} satisfies WorkspaceRuntimeTab;

const note = {
  id: "note",
  kind: "markdown",
  title: "Notes.md",
  size: 45,
  source: { type: "webFileHandle", id: "handle" },
  status: "loaded",
  workingCopyCacheId: "my-edits",
  textDirty: true,
  updatedAt: 64,
} satisfies WorkspaceRuntimeTab;

const historyKey = "shiori:recent:v1";

function workspace(tabs: WorkspaceRuntimeTab[]) {
  return createWorkspaceStore({ tabs, activeTabId: null, folderPaths: [] });
}

function externalUpdate(key: string | null = historyKey) {
  window.dispatchEvent(new window.StorageEvent("storage", { key, storageArea: localStorage }));
}

function button({ container, name }: { container: HTMLElement; name: string }) {
  const item = Array.from(container.querySelectorAll("button")).find(
    (node) => (node.getAttribute("aria-label") ?? node.textContent.trim()) === name,
  );
  if (!item) throw new Error("Missing Home action " + name);
  return item;
}

describe("Home while documents and history change", () => {
  beforeEach(async () => {
    localStorage.clear();
    await i18n.changeLanguage("en");
    Object.defineProperty(window, "showOpenFilePicker", {
      configurable: true,
      value: async () => [],
    });
  });

  afterEach(() => {
    cleanup();
    Reflect.deleteProperty(window, "showOpenFilePicker");
    localStorage.clear();
  });

  test("a late PDF appears beside the focused file and opens its suspended tab", () => {
    const store = workspace([note]);
    const opened: string[] = [];
    const { container } = render(
      <TestLanding
        workspace={store}
        onActivate={async (id) => { opened.push(id); }}
        onReopen={async () => { throw new Error("An open tab needs no file access"); }}
        needsExport={(tab) => tab.id === report.id}
      />,
    );
    const current = button({ container, name: note.title });
    current.focus();
    act(() => store.setState({ tabs: [note, report] }));
    expect(document.activeElement === current).toBe(true);
    const arrived = button({ container, name: report.title });
    expect(arrived.textContent).toContain("Not exported");
    expect(arrived.textContent).toContain("7");
    fireEvent.click(arrived);
    expect(opened).toEqual([report.id]);
  });

  test("a linked tab hides its own edited copy but keeps another edition of the file", async () => {
    const entry = {
      name: note.title, size: note.size, pages: 0, kind: note.kind,
      webFileHandleId: note.source.id, textDirty: true, hash: "one", cacheId: "my-edits",
    };
    recordRecent(entry);
    const store = workspace([note]);
    const opened: RecentEntry[] = [];
    const view = render(
      <TestLanding
        workspace={store}
        onReopen={async (row) => { opened.push(row); return true; }}
      />,
    );
    const rows = () => view.getAllByRole("button", { name: note.title });
    expect(rows()).toHaveLength(1);
    const current = button({ container: view.container, name: note.title });
    current.focus();
    act(() => { recordRecent({ ...entry, hash: "two", cacheId: "other-edits" }); });
    expect(rows()).toHaveLength(2);
    expect(document.activeElement === current).toBe(true);
    const other = rows().find((node) => node !== current);
    if (!other) throw new Error("Missing the other edited version");
    await act(async () => { fireEvent.click(other); });
    expect(opened.map((row) => row.cacheId)).toEqual(["other-edits"]);
  });

  test("a handle and cache with equal IDs are independent, including identical titles", () => {
    const store = workspace([report]);
    recordRecent({ name: report.title, size: report.size, pages: 12, webFileHandleId: report.source.id });
    const view = render(<TestLanding workspace={store} />);
    expect(view.getAllByRole("button", { name: report.title })).toHaveLength(2);
  });

  test("two namesakes stay in strip order and show a distinguishing location", () => {
    const left: WorkspaceRuntimeTab = {
      ...report, source: { type: "path", path: "/private/alpha/files/Report.pdf" },
    };
    const right: WorkspaceRuntimeTab = {
      ...report, id: "other", status: "unavailable", updatedAt: 57,
      source: { type: "path", path: "C:\\private\\beta\\files\\Report.pdf" },
    };
    const opened: string[] = [];
    const view = render(
      <TestLanding
        workspace={workspace([left, right])}
        onActivate={async (id) => { opened.push(id); }}
      />,
    );
    const rows = view.getAllByRole("button", { name: report.title });
    const first = rows[0];
    const second = rows[1];
    if (!first || !second) throw new Error("Missing an open file");
    expect(first.textContent).toContain("alpha");
    expect(second.textContent).toContain("beta");
    expect(second.textContent).toContain("File not found");
    fireEvent.click(second);
    expect(opened).toEqual([right.id]);
  });

  test("a merged file stays identifiable when it moves from open tabs into history", () => {
    recordMergedPdfRecent({ name: report.title, size: report.size, pages: 12, cacheId: report.source.id });
    const store = workspace([report]);
    const { container } = render(<TestLanding workspace={store} />);
    const file = () => button({ container, name: report.title });
    expect(file().textContent).toContain("Merged PDF");
    act(() => store.setState({ tabs: [] }));
    expect(file().textContent).toContain("Merged PDF");
    fireEvent.click(button({ container, name: "Remove Report.pdf from recent documents" }));
    expect(container.textContent).toContain("Remove merged PDF?");
  });

  test("Word documents are identified by format in either list", () => {
    const title = "Programme.docx";
    const word: WorkspaceRuntimeTab = { ...report, title, kind: "docx", status: "loaded", pdfView: undefined };
    const store = workspace([word]);
    recordRecent({ name: title, kind: "docx", pages: 0, size: word.size, cacheId: report.source.id });
    const { container } = render(<TestLanding workspace={store} />);
    const file = () => button({ container, name: title });
    expect(file().textContent).toContain("Word");
    act(() => store.setState({ tabs: [] }));
    expect(file().textContent).toContain("Word");
  });

  test("history updates preserve an access warning only for that version", async () => {
    const entry = { name: report.title, size: report.size, pages: 12, webFileHandleId: "linked", hash: "a" };
    recordRecent(entry);
    const { container } = render(<TestLanding onReopen={async () => false} />);
    const row = button({ container, name: report.title });
    await act(async () => { fireEvent.click(row); });
    row.focus();
    act(() => {
      updateRecentLastPage("linked", 8);
      recordRecent({ name: "Other.pdf", size: 241, pages: 2, cacheId: "other" });
    });
    expect(container.textContent).toContain("Other");
    expect(row.textContent).toContain("Needs access");
    expect(document.activeElement === row).toBe(true);
    act(() => { recordRecent({ ...entry, hash: "b" }); });
    expect(button({ container, name: report.title }).textContent).not.toContain("Needs access");
  });

  test("a broken history offers a retry, then honors external changes and clear", () => {
    const list = workspace([report]);
    localStorage.setItem(historyKey, "{");
    const { container } = render(<TestLanding workspace={list} />);
    const retry = button({ container, name: "Retry" });
    expect(button({ container, name: report.title }).disabled).toBe(false);
    expect(localStorage.getItem(historyKey)).toBe("{");
    const entry = { name: "Letter.pdf", size: 30, pages: 2, cacheId: "letter", savedAt: 5 };
    localStorage.setItem(historyKey, JSON.stringify([entry]));
    fireEvent.click(retry);
    expect(button({ container, name: entry.name }).disabled).toBe(false);
    localStorage.setItem(historyKey, JSON.stringify([{ ...entry, name: "New.pdf" }]));
    act(() => externalUpdate());
    expect(button({ container, name: "New.pdf" }).disabled).toBe(false);
    localStorage.clear();
    act(() => externalUpdate(null));
    expect(Array.from(container.querySelectorAll("button")).some((node) =>
      node.getAttribute("aria-label") === "New.pdf",
    )).toBe(false);
    expect(button({ container, name: report.title }).disabled).toBe(false);
    expect(getRecent()).toEqual([]);
  });

  test("closing hands focus to the next document only when the focused tab disappears", async () => {
    const store = workspace([report, note]);
    const permit = Promise.withResolvers<void>();
    const { container } = render(
      <TestLanding
        workspace={store}
        onClose={async (id) => {
          await permit.promise;
          store.setState(({ tabs }) => ({ tabs: tabs.filter((tab) => tab.id !== id) }));
        }}
      />,
    );
    const close = button({ container, name: "Close “Report.pdf”" });
    close.focus();
    fireEvent.click(close);
    expect(document.activeElement === close).toBe(true);
    await act(async () => { permit.resolve(); });
    expect(document.activeElement === button({ container, name: note.title })).toBe(true);
  });

  test("a refused close preserves focus and a later removal respects a move elsewhere", async () => {
    const store = workspace([report, note]);
    const { container } = render(<TestLanding workspace={store} />);
    const close = button({ container, name: "Close “Report.pdf”" });
    close.focus();
    await act(async () => { fireEvent.click(close); });
    expect(document.activeElement === close).toBe(true);
    const picker = button({ container, name: "Open file" });
    picker.focus();
    act(() => store.setState({ tabs: [note] }));
    expect(document.activeElement === picker).toBe(true);
  });
});
