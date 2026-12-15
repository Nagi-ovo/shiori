import "../../test/setupDom";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import i18n from "../../i18n";
import type { PdfDocument, PdfEngine } from "../../pdf/engine/types";
import { overlay } from "../../pdf/export/contentText/fixtures.test-support";
import { fakePdfDocument, withFakePdfEngine } from "../../test/fakePdfEngine";
import type { PageModel } from "../../pdf/model/types";
import { useEditorStore } from "../store/store";
import type { FindPanel as FindPanelComponent } from "./FindPanel";

const initialSnapshot = useEditorStore.getState();
let FindPanel: typeof FindPanelComponent;

const pages: PageModel[] = [
  { id: "p1", sourceIndex: 0, rotation: 0, widthPt: 100, heightPt: 200 },
  { id: "p2", sourceIndex: 1, rotation: 0, widthPt: 100, heightPt: 200 },
  { id: "p3", sourceIndex: 2, rotation: 0, widthPt: 100, heightPt: 200 },
];

// Each fake document's page texts, as the engine reads them: one item per
// page, or the page's items with their geometry. The calls count how often
// the engine was asked.
type FakeItem = { str: string; x: number; y: number; width: number; hasEOL: boolean };
const texts = new WeakMap<PdfDocument, Array<string | FakeItem[]>>();
let pageTextCalls = 0;
const textOf = (doc: PdfDocument, sourceIndex: number) => {
  const page = texts.get(doc)?.[sourceIndex] ?? "";
  const items = typeof page === "string"
    ? [{ str: page, dir: "ltr", transform: [1, 0, 0, 1, 0, 0], width: 0, height: 0, fontName: "f", hasEOL: false }]
    : page.map(({ str, x, y, width, hasEOL }) => ({
        str, dir: "ltr", transform: [10, 0, 0, 10, x, y], width, height: 10, fontName: "f", hasEOL,
      }));
  return {
    content: { items, styles: {}, lang: null },
    glyphs: null,
    fontNames: new Map(),
    faceFamilies: new Map(),
  };
};
const readPageText: PdfEngine["pageText"] = async (doc, sourceIndex) => {
  pageTextCalls += 1;
  return textOf(doc, sourceIndex);
};
let pageText = readPageText;
withFakePdfEngine({ pageText: (...args) => pageText(...args) });

describe("FindPanel navigation", () => {
  beforeAll(async () => {
    installDomMatrix();
    FindPanel = (await import("./FindPanel")).FindPanel;
  });

  beforeEach(async () => {
    cleanup();
    document.body.replaceChildren();
    useEditorStore.setState(initialSnapshot, true);
    pageTextCalls = 0;
    pageText = readPageText;
    await i18n.changeLanguage("en");
  });

  afterEach(() => {
    cleanup();
    document.body.replaceChildren();
    useEditorStore.setState(initialSnapshot, true);
  });

  test("the named search field announces results even without a visible excerpt", async () => {
    const view = render(
      <FindPanel doc={fakeDoc(["alpha", "beta", "alpha"])} pages={pages} open onClose={() => undefined} />,
    );
    const user = userEvent.setup();
    const input = view.getByRole("textbox", { name: "Find in document" });
    const status = () => view.getByRole("status").textContent;
    await user.type(input, "alpha");
    await waitFor(() => expect(status()).toBe("1 / 2 matches"));
    await user.keyboard("{Enter}");
    await waitFor(() => expect(status()).toBe("2 / 2 matches"));
    await user.type(input, "z");
    await waitFor(() => expect(status()).toBe("No matches"));
    await user.keyboard("{Control>}a{/Control}{Backspace}");
    await waitFor(() => expect(status()).toBe("Type to search this PDF"));
  });

  test("stepping from the query keeps the caret while Tab reaches all three buttons", async () => {
    const view = render(
      <FindPanel doc={fakeDoc(["alpha", "alphabet", "omega"])} pages={pages} open onClose={() => undefined} />,
    );
    const user = userEvent.setup();
    const input = await view.findByPlaceholderText("Find in document");
    await user.type(input, "alpha");
    await view.findByText("1 / 2 matches");
    const previous = view.getByRole("button", { name: "Previous match" });
    const next = view.getByRole("button", { name: "Next match" });
    await user.click(next);
    await view.findByText("2 / 2 matches");
    expect(document.activeElement === input).toBe(true);
    await user.keyboard("bet");
    await view.findByText("1 / 1 matches");
    expect(view.getByDisplayValue("alphabet") === input).toBe(true);
    await user.click(previous);
    expect(document.activeElement === input).toBe(true);
    await user.tab();
    expect(document.activeElement === previous).toBe(true);
    await user.keyboard("{Enter}");
    expect(document.activeElement === previous).toBe(true);
    await user.tab();
    expect(document.activeElement === next).toBe(true);
    await user.tab();
    expect(document.activeElement === view.getByRole("button", { name: "Close find" })).toBe(true);
  });

  test("adding and undoing a highlight preserve Find progress on a corrected PDF", async () => {
    useEditorStore.setState({ model: { pages, overlays: [overlay({ pageId: "p3" })] } });
    const doc = fakeDoc(["alpha", "needle", "omega"]);
    const pending = Promise.withResolvers<void>();
    pageText = async (doc, sourceIndex) => {
      if (pageTextCalls++ > 0) await pending.promise;
      return textOf(doc, sourceIndex);
    };
    const view = render(<FindPanel doc={doc} pages={pages} open onClose={() => undefined} />);
    const input = await view.findByPlaceholderText("Find in document");
    await userEvent.setup().type(input, "needle");
    await view.findByText("Indexing 1 / 3 pages");
    try {
      await act(async () => {
        useEditorStore.getState().addOverlay({
          type: "highlight", id: "note", pageId: "p1", color: "#ffff00", opacity: 0.4,
          rects: [{ x: 10, y: 35, w: 20, h: 10 }],
        });
      });
      expect(view.queryByText("Indexing 1 / 3 pages")).not.toBeNull();
      await act(async () => useEditorStore.getState().undo());
      expect(view.queryByText("Indexing 1 / 3 pages")).not.toBeNull();
    } finally {
      await act(async () => pending.resolve());
    }
    await view.findByText("1 / 1 matches");
    expect(useEditorStore.getState().searchMatchHighlight?.pageId).toBe("p2");
  });

  test("requests Canvas page jumps as the active match changes", async () => {
    const view = render(
      <FindPanel
        doc={fakeDoc(["alpha", "needle first", "needle second"])}
        pages={pages}
        open
        onClose={() => undefined}
      />,
    );
    const input = await view.findByPlaceholderText("Find in document");
    const user = userEvent.setup();

    await user.type(input, "needle");

    await waitFor(() => {
      expect(useEditorStore.getState().pageJump).toEqual({
        pageId: "p2",
        index: 1,
        offsetY: null,
      });
    });

    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => {
      expect(useEditorStore.getState().pageJump).toEqual({
        pageId: "p3",
        index: 2,
        offsetY: null,
      });
    });
  });

  test("keeps query and index across close/reopen without re-extracting", async () => {
    const doc = fakeDoc(["alpha", "needle first", "needle second"]);

    const view = render(
      <FindPanel doc={doc} pages={pages} open onClose={() => undefined} />,
    );
    const input = await view.findByPlaceholderText("Find in document");
    const user = userEvent.setup();
    await user.type(input, "needle");

    await waitFor(() => {
      expect(useEditorStore.getState().pageJump).toMatchObject({ pageId: "p2" });
    });
    const callsAfterFirstIndex = pageTextCalls;
    expect(callsAfterFirstIndex).toBeGreaterThan(0);

    await act(async () => {
      view.rerender(
        <FindPanel doc={doc} pages={pages} open={false} onClose={() => undefined} />,
      );
    });
    act(() => useEditorStore.setState({ activePageId: "p3", pageJump: null }));
    await act(async () => {
      view.rerender(
        <FindPanel doc={doc} pages={pages} open onClose={() => undefined} />,
      );
    });

    const reopened = await view.findByPlaceholderText("Find in document");
    expect(view.getByDisplayValue("needle")).toBe(reopened);
    await waitFor(() => {
      expect(useEditorStore.getState().searchMatchHighlight).toMatchObject({
        pageId: "p2",
      });
    });
    expect(pageTextCalls).toBe(callsAfterFirstIndex);
    expect(useEditorStore.getState().pageJump).toBeNull();
    expect(useEditorStore.getState().activePageId).toBe("p3");
    fireEvent.keyDown(reopened, { key: "Enter" });
    await view.findByText("2 / 2 matches");
    expect(useEditorStore.getState().pageJump?.pageId).toBe("p3");
    fireEvent.keyDown(reopened, { key: "Enter", shiftKey: true });
    expect(useEditorStore.getState().pageJump?.pageId).toBe("p2");
  });

  test("each explicit step brings the only match back after a manual jump", async () => {
    const doc = fakeDoc(["alpha", "needle", "omega"]);
    const view = render(<FindPanel doc={doc} pages={pages} open onClose={() => undefined} />);
    const input = await view.findByPlaceholderText("Find in document");
    await userEvent.setup().type(input, "needle");
    await view.findByText("1 / 1 matches");
    const steps = [
      () => fireEvent.keyDown(input, { key: "Enter" }),
      () => fireEvent.keyDown(input, { key: "Enter", shiftKey: true }),
      () => fireEvent.keyDown(input, { key: "F3" }),
      () => fireEvent.keyDown(input, { key: "g", ctrlKey: true }),
      () => fireEvent.keyDown(input, { key: "ArrowUp" }),
      () => fireEvent.click(view.getByRole("button", { name: "Next match" })),
      () => fireEvent.click(view.getByRole("button", { name: "Previous match" })),
    ];
    for (const step of steps) {
      act(() => useEditorStore.setState({ pageJump: null, activePageId: "p3" }));
      step();
      expect(useEditorStore.getState().pageJump?.pageId).toBe("p2");
      expect(view.queryByText("1 / 1 matches")).not.toBeNull();
    }
  });

  test("scrolling the document while Find indexes leaves navigation to the reader", async () => {
    const pending = Promise.withResolvers<void>();
    pageText = async (doc, index) => {
      if (index === 1) await pending.promise;
      return textOf(doc, index);
    };
    const scroller = document.createElement("div");
    scroller.dataset.shioriPdfScroller = "";
    document.body.append(scroller);
    const doc = fakeDoc(["alpha", "needle", "omega"]);
    const view = render(<FindPanel doc={doc} pages={pages} open onClose={() => undefined} />);
    const input = await view.findByPlaceholderText("Find in document");
    await userEvent.setup().type(input, "needle");
    await view.findByText("Indexing 1 / 3 pages");
    fireEvent.wheel(scroller, { deltaY: 470 });
    await act(async () => pending.resolve());
    await view.findByText("1 / 1 matches");
    expect(useEditorStore.getState().pageJump).toBeNull();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(useEditorStore.getState().pageJump?.pageId).toBe("p2");
  });

  test("undo restores the matches when the text edit is still indexing", async () => {
    useEditorStore.setState({ model: { pages, overlays: [] } });
    const doc = fakeDoc(["alpha", "needle", "omega"]);
    const view = render(<FindPanel doc={doc} pages={pages} open onClose={() => undefined} />);
    const input = await view.findByPlaceholderText("Find in document");
    await userEvent.setup().type(input, "needle");
    await view.findByText("1 / 1 matches");

    const pending = Promise.withResolvers<void>();
    pageText = async () => {
      pageText = readPageText;
      await pending.promise;
      return textOf(fakeDoc(["obsolete"]), 0);
    };
    act(() => useEditorStore.getState().addOverlay(overlay({ pageId: "p1" })));
    await view.findByText("Indexing 0 / 3 pages");
    act(() => useEditorStore.getState().undo());
    await act(async () => pending.resolve());

    await view.findByText("1 / 1 matches");
    expect(useEditorStore.getState().searchMatchHighlight).toMatchObject({
      pageId: "p2", charStart: 0, charEnd: 6,
    });
  });

  test("does not jump when the active match page is already visible", async () => {
    const view = render(
      <FindPanel
        doc={fakeDoc(["alpha", "needle visible", "omega"])}
        pages={pages}
        open
        onClose={() => undefined}
      />,
    );
    document.body.append(visiblePageNode("p2"));
    const input = await view.findByPlaceholderText("Find in document");
    const user = userEvent.setup();

    await user.type(input, "needle");

    await waitFor(() => {
      expect(useEditorStore.getState().searchMatchHighlight).toMatchObject({
        pageId: "p2",
      });
    });
    expect(useEditorStore.getState().pageJump).toBeNull();
  });

  test("highlights the original source range after Unicode case folding", async () => {
    const view = render(
      <FindPanel
        doc={fakeDoc(["İABC", "", ""])}
        pages={pages}
        open
        onClose={() => undefined}
      />,
    );
    const input = await view.findByPlaceholderText("Find in document");
    await userEvent.setup().type(input, "ABC");

    await waitFor(() => {
      expect(useEditorStore.getState().searchMatchHighlight).toEqual({
        pageId: "p1",
        charStart: 1,
        charEnd: 4,
      });
    });
  });

  test("does not match across a column jump", async () => {
    // Column one ends "until the end."; column two starts on the same
    // baseline, so the line end is a hard break, not a wrap.
    const view = render(
      <FindPanel
        doc={fakeDoc([
          [
            { str: "until the end.", x: 72, y: 700, width: 70, hasEOL: true },
            { str: "Column two starts", x: 300, y: 700, width: 85, hasEOL: false },
          ],
          "",
          "",
        ])}
        pages={pages}
        open
        onClose={() => undefined}
      />,
    );
    const input = await view.findByPlaceholderText("Find in document");
    const user = userEvent.setup();
    await user.type(input, "Column two");
    await waitFor(() => {
      expect(useEditorStore.getState().searchMatchHighlight).toEqual({
        pageId: "p1",
        charStart: 15,
        charEnd: 25,
      });
    });
    await user.clear(input);
    await user.type(input, "the end. Column two");
    await waitFor(() => {
      expect(useEditorStore.getState().searchMatchHighlight).toBeNull();
    });
  });

  test("finds a CJK phrase across a line wrap", async () => {
    // "运行中" ends a filled line; "文档" continues the next one.
    const view = render(
      <FindPanel
        doc={fakeDoc([
          [
            { str: "这是一个运行中", x: 72, y: 700, width: 70, hasEOL: true },
            { str: "文档的内容", x: 72, y: 688, width: 50, hasEOL: false },
          ],
          "",
          "",
        ])}
        pages={pages}
        open
        onClose={() => undefined}
      />,
    );
    const input = await view.findByPlaceholderText("Find in document");
    await userEvent.setup().type(input, "运行中文档");
    // The highlight addresses the page text, wrap separator included.
    await waitFor(() => {
      expect(useEditorStore.getState().searchMatchHighlight).toEqual({
        pageId: "p1",
        charStart: 4,
        charEnd: 10,
      });
    });
  });

  test("fails closed instead of crashing on a pathological search map", async () => {
    const originalError = console.error;
    console.error = () => undefined;
    try {
      const view = render(
        <FindPanel
          doc={fakeDoc(["İ".repeat(50_001), "", ""])}
          pages={pages}
          open
          onClose={() => undefined}
        />,
      );
      const input = await view.findByPlaceholderText("Find in document");
      await userEvent.setup().type(input, "i");
      await view.findByText(
        "Couldn't index this document. Close and reopen the file to search it.",
      );
      expect(useEditorStore.getState().searchMatchHighlight).toBeNull();
    } finally {
      console.error = originalError;
    }
  });

  test("stops reading pages when the panel closes mid-read", async () => {
    let release: () => void = () => {};
    const stalled = new Promise<void>((resolve) => {
      release = resolve;
    });
    pageText = async (doc, sourceIndex) => {
      pageTextCalls += 1;
      await stalled;
      return textOf(doc, sourceIndex);
    };
    const doc = fakeDoc(["needle", "needle", "needle"]);
    const view = render(<FindPanel doc={doc} pages={pages} open onClose={() => undefined} />);
    await waitFor(() => expect(pageTextCalls).toBe(1));
    await act(async () => {
      view.rerender(<FindPanel doc={doc} pages={pages} open={false} onClose={() => undefined} />);
    });
    await act(async () => {
      release();
      await stalled;
    });
    // The first page's read finishes into a closed panel; no second one starts.
    expect(pageTextCalls).toBe(1);
  });

});

function fakeDoc(pageTexts: Array<string | FakeItem[]>): PdfDocument {
  const doc = fakePdfDocument();
  texts.set(doc, pageTexts);
  return doc;
}

function installDomMatrix(): void {
  if (typeof globalThis.DOMMatrix !== "undefined") return;
  class TestDOMMatrix {}
  Object.defineProperty(globalThis, "DOMMatrix", {
    configurable: true,
    value: TestDOMMatrix,
  });
}

function visiblePageNode(pageId: string): HTMLElement {
  const scroller = document.createElement("div");
  scroller.style.overflowY = "auto";
  Object.defineProperty(scroller, "clientHeight", {
    configurable: true,
    value: 500,
  });
  Object.defineProperty(scroller, "scrollHeight", {
    configurable: true,
    value: 1000,
  });
  scroller.getBoundingClientRect = () =>
    rect({ top: 0, bottom: 500, left: 0, right: 600 });

  const page = document.createElement("div");
  page.dataset.shioriPageId = pageId;
  page.getBoundingClientRect = () =>
    rect({ top: 100, bottom: 300, left: 80, right: 480 });
  scroller.append(page);
  return scroller;
}

function rect({
  top,
  bottom,
  left,
  right,
}: {
  top: number;
  bottom: number;
  left: number;
  right: number;
}): DOMRect {
  return {
    top,
    bottom,
    left,
    right,
    x: left,
    y: top,
    width: right - left,
    height: bottom - top,
    toJSON: () => ({}),
  } as DOMRect;
}
