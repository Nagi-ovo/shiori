import "../../test/setupDom";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import i18n from "../../i18n";
import {
  forgetRecent,
  getRecent,
  recordRecent,
  type RecentEntry,
} from "../recentDocs";
import { useAppStore } from "../store/store";
import { subscribe } from "../toast";
import { TestLanding } from "../../test/TestLanding";

describe("Landing recent documents", () => {
  beforeEach(async () => {
    cleanup();
    localStorage.clear();
    sessionStorage.clear();
    installWebFilePicker();
    await i18n.changeLanguage("en");
  });

  afterEach(() => {
    cleanup();
    Reflect.deleteProperty(window, "showOpenFilePicker");
  });

  test("a newly recorded document is available without returning to Home again", async () => {
    const view = renderLanding();
    act(() => { seedWebRecent(); });
    const row = await findRecentRow(view.container);
    expect(row.getAttribute("aria-label")).toBe("paper.pdf");
  });

  test("keeps a failed web recent visible and marks it as needing access", async () => {
    seedWebRecent();

    const view = renderLanding({
      onReopen: async () => false,
    });

    const row = await findRecentRow(view.container);
    await act(async () => {
      fireEvent.click(row);
      await Promise.resolve();
    });

    expect(await view.findByText("Needs access")).toBeTruthy();
    expect(findRecentRowSync(view.container)).toBeTruthy();
  });

  test("removes the row when App has removed the stale recent entry", async () => {
    const entry = seedWebRecent();

    const view = renderLanding({
      onReopen: async () => {
        forgetRecent(entry);
        return false;
      },
    });

    const row = await findRecentRow(view.container);
    await act(async () => {
      fireEvent.click(row);
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(findRecentRowSync(view.container)).toBeNull();
    });
    expect(view.getByRole("button", { name: "Open file" })).toBeTruthy();
  });

  test("does not show web recents in browsers that cannot reopen them", async () => {
    seedWebRecent();
    Reflect.deleteProperty(window, "showOpenFilePicker");

    const view = renderLanding();

    expect(findRecentRowSync(view.container)).toBeNull();
    expect(view.getByText(/pick the same file again/i)).toBeTruthy();
  });

  test("offers the edited copy if its original file picker is unavailable", () => {
    Reflect.deleteProperty(window, "showOpenFilePicker");
    const notes = {
      name: "notes.md",
      pages: 0,
      size: 162,
      kind: "markdown",
      webFileHandleId: "original",
      cacheId: "local-edit",
      textPreview: "Call at noon.",
    } satisfies Omit<RecentEntry, "savedAt">;
    recordRecent(notes);
    recordRecent({ ...seedWebRecent(), cacheId: "older-pdf" });
    const opened: RecentEntry[] = [];
    const view = renderLanding({
      onReopen: async (entry) => {
        opened.push(entry);
        return true;
      },
    });

    expect(findRecentRowSync(view.container)).toBeNull();
    fireEvent.click(requiredElement(view.container, '[aria-label="notes.md"]'));
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatchObject(notes);
  });

  test("distinguishes an edited original and a separate unsaved copy with the same name", () => {
    const note = {
      kind: "markdown", name: "Meeting.md", pages: 0, textDirty: true, size: 92,
    } satisfies Omit<RecentEntry, "savedAt">;
    recordRecent({ ...note, webFileHandleId: "file", cacheId: "linked" });
    recordRecent({ ...note, cacheId: "separate" });
    const reopened: string[] = [];
    const view = renderLanding({
      onReopen: async (entry) => {
        if (entry.cacheId) reopened.push(entry.cacheId);
        return true;
      },
    });
    expect(view.getByText("Unsaved edits")).toBeTruthy();
    fireEvent.click(view.getByText("Unsaved copy"));
    expect(reopened).toEqual(["separate"]);
  });

  test("shows an app-local Markdown recent on desktop and web", async () => {
    recordRecent({
      name: "notes.md",
      pages: 0,
      size: 128,
      kind: "markdown",
      cacheId: "working-notes",
      textPreview: "Latest local edits",
    });

    const view = renderLanding();
    await waitFor(() => {
      expect(view.container.querySelector('[aria-label="notes.md"]')).toBeTruthy();
    });
  });
});

describe("Opening files and preferences from Home", () => {
  beforeEach(async () => {
    localStorage.clear();
    sessionStorage.clear();
    installWebFilePicker();
    await i18n.changeLanguage("en");
  });

  afterEach(() => {
    cleanup();
    useAppStore.setState({ showSettings: false, showShortcuts: false });
    Reflect.deleteProperty(window, "showOpenFilePicker");
  });

  test("the main file action explains accepted formats and PDF limits and opens once", () => {
    let picks = 0;
    const view = render(<TestLanding onOpen={() => { picks++; }} />);
    const open = view.getByRole("button", {
      name: "Open file",
      description: /PDF.*DOCX.*Markdown.*HTML.*200.*500 pages/i,
    });
    expect(view.getByRole("main").contains(open)).toBe(true);
    fireEvent.click(open);
    expect(picks).toBe(1);
  });

  test("Settings and keyboard help are available before opening a file", () => {
    const view = renderLanding();
    fireEvent.click(view.getByRole("button", { name: "Settings" }));
    expect(useAppStore.getState().showSettings).toBe(true);
    act(() => { useAppStore.getState().setShowSettings(false); });
    fireEvent.click(view.getByRole("button", { name: /Keyboard shortcuts/ }));
    expect(useAppStore.getState().showShortcuts).toBe(true);
  });

  test("changing languages keeps focus and updates file actions in place", async () => {
    seedWebRecent();
    const view = renderLanding();
    const selector = view.getByRole("combobox", { name: "Language" });
    selector.focus();
    for (const { language, action } of [
      { language: "zh", action: "打开文件" },
      { language: "ja", action: "ファイルを開く" },
      { language: "en", action: "Open file" },
    ]) {
      await act(async () => {
        fireEvent.change(selector, { target: { value: language } });
      });
      expect(document.activeElement === selector).toBe(true);
      expect(document.documentElement.lang).toBe(language);
      expect(view.getByRole("button", { name: action })).toBeTruthy();
      expect(view.getByRole("button", { name: "paper.pdf" })).toBeTruthy();
    }
  });

  test("composing text does not open help, but the shortcut still works after composition", () => {
    const view = renderLanding();
    const active = view.getByRole("button", { name: "Open file" });
    fireEvent.keyDown(active, { key: "/", ctrlKey: true, isComposing: true });
    expect(useAppStore.getState().showShortcuts).toBe(false);
    fireEvent.keyDown(active, { key: "/", ctrlKey: true });
    expect(useAppStore.getState().showShortcuts).toBe(true);
  });
});

function renderLanding({
  onReopen = async () => true,
}: {
  onReopen?: (entry: RecentEntry) => Promise<boolean>;
} = {}) {
  return render(
    <TestLanding
      onOpen={() => undefined}
      onReopen={onReopen}
      onOpenChangelog={() => undefined}
    />,
  );
}

function seedWebRecent(): RecentEntry {
  recordRecent({
    name: "paper.pdf",
    pages: 12,
    size: 2048,
    hash: "hash-paper",
    webFileHandleId: "handle-paper",
  });
  const entry = getRecent()[0];
  if (!entry) throw new Error("recent entry expected");
  return entry;
}

function installWebFilePicker(): void {
  Object.defineProperty(window, "showOpenFilePicker", {
    configurable: true,
    value: async () => [],
  });
}

function requiredElement(container: HTMLElement, selector: string): HTMLElement {
  const element = container.querySelector<HTMLElement>(selector);
  if (!element) throw new Error(`Expected ${selector}`);
  return element;
}

async function findRecentRow(container: HTMLElement): Promise<HTMLElement> {
  await waitFor(() => {
    expect(findRecentRowSync(container)).toBeTruthy();
  });
  return requiredElement(container, '[aria-label="paper.pdf"]');
}

function findRecentRowSync(container: HTMLElement): HTMLElement | null {
  return container.querySelector('[aria-label="paper.pdf"]');
}

describe("Landing drop handling", () => {
  beforeEach(async () => {
    cleanup();
    await i18n.changeLanguage("en");
  });

  afterEach(() => cleanup());

  function dropOn(
    view: ReturnType<typeof render>,
    init: { files?: File[]; folderNames?: string[] },
  ) {
    const files = init.files ?? [];
    const items = [
      ...files.map((file) => ({
        kind: "file" as const,
        webkitGetAsEntry: () => ({ isDirectory: false }),
        getAsFile: () => file,
      })),
      ...(init.folderNames ?? []).map(() => ({
        kind: "file" as const,
        webkitGetAsEntry: () => ({ isDirectory: true }),
        getAsFile: () => null,
      })),
    ];
    const surface = view.container.firstElementChild;
    if (!surface) throw new Error("Expected a drop surface");
    fireEvent.drop(surface, { dataTransfer: { files, items } });
  }

  test("only a file drag offers to open and moving between controls keeps the cue", () => {
    const view = renderLanding();
    const open = view.getByRole("button", { name: "Open file" });
    fireEvent.dragOver(open, { dataTransfer: { types: ["text/plain"] } });
    expect(view.queryByText("Drop to open") === null).toBe(true);
    const transfer = { types: ["Files"] };
    fireEvent.dragOver(open, { dataTransfer: transfer });
    expect(view.getByText("Drop to open")).toBeTruthy();
    const settings = view.getByRole("button", { name: "Settings" });
    // happy-dom aliases DragEvent to Event, which drops relatedTarget.
    fireEvent(open, new MouseEvent("dragleave", { bubbles: true, relatedTarget: settings }));
    expect(view.getByText("Drop to open")).toBeTruthy();
    fireEvent.dragLeave(settings, { dataTransfer: transfer, relatedTarget: null });
    expect(view.queryByText("Drop to open") === null).toBe(true);
  });

  test("explains a dropped folder instead of doing nothing", async () => {
    // A folder arrives as an entry with no file behind it, so the open loop
    // silently did nothing: no page, no error, no explanation. The string
    // for this existed and had never been rendered.
    const seen: string[] = [];
    const stop = subscribe((items) => {
      for (const item of items) {
        if (typeof item.message === "string") seen.push(item.message);
      }
    });
    try {
      const view = render(
        <TestLanding
          onOpen={() => undefined}
          onReopen={async () => false}
          onOpenChangelog={() => undefined}
        />,
      );

      dropOn(view, { folderNames: ["notes"] });

      await waitFor(() => {
        expect(seen).toContain("Opening a folder needs the desktop app.");
      });
    } finally {
      stop();
    }
  });

  test("dropping multiple files keeps their selection order", async () => {
    let selection: string[] = [];
    const view = render(
      <TestLanding
        onOpen={(files) => {
          selection = files?.map((file) => file.name) ?? [];
        }}
        onReopen={async () => false}
        onOpenChangelog={() => undefined}
      />,
    );

    dropOn(view, {
      files: [
        new File(["a"], "first.pdf", { type: "application/pdf" }),
        new File(["b"], "notes.md"),
        new File(["c"], "third.pdf", { type: "application/pdf" }),
      ],
    });

    await waitFor(() => expect(selection).toEqual(["first.pdf", "notes.md", "third.pdf"]));
  });
});
