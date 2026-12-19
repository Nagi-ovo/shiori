import "../../test/setupDom";
import { act, cleanup, fireEvent, render, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { VirtuosoMockContext } from "react-virtuoso";
import i18n from "../../i18n";
import type { Overlay, PageModel } from "../../pdf/model/types";
import { fakePdfDocument } from "../../test/fakePdfEngine";
import {
  activePdfEditorStore,
  createPdfEditorStore,
  EditorStoreContext,
  setActivePdfEditorStoreResolver,
  useAppStore,
  type PdfEditorStoreApi,
} from "../store/store";
import { subscribe, toast, type ToastItem } from "../toast";
import { Modal } from "./Modal";
import { Thumbnails } from "./Thumbnails";
import { ToastHost } from "./ToastHost";
import { useCanvasKeyboard } from "./useCanvasKeyboard";

// What can go wrong between a key on the window and the canvas command:
// - a focused widget handles the key (the thumbnail rail pages on arrows, the
//   tab strip walks tabs, the navigator handle resizes) and the canvas acts
//   on it as well, nudging the selected annotation; the rail at its first
//   or last page, with no page to go to, still owns the arrow;
// - a button the reader tabbed to loses Enter and Space to the canvas, so
//   Enter places the armed tool instead of pressing the button;
// - a button a click focused takes Space away from panning;
// - Cmd+V in one tab ignores what Cmd+C copied in another;
// - an arrow held while the window loses focus never sends its keyup, so
//   the one-step-per-hold latch stays set and every later nudge lands
//   with no undo step while redo keeps the state from before it;
// - an arrow on a selection that cannot move (locked, or a contentText edit
//   pinned to its glyphs) records an undo step, clears redo and swallows
//   the key, so the page does not scroll either;
// - the body or skip-link destination has focus and the browser cannot
//   scroll the PDF, or both the canvas and a focused pane take a scroll key.

const page: PageModel = { id: "p1", sourceIndex: -1, blank: true, rotation: 0, widthPt: 612, heightPt: 792 };
const rect: Overlay = {
  type: "rect",
  id: "r1",
  pageId: "p1",
  rect: { x: 100, y: 100, w: 50, h: 50 },
  color: "#000000",
  fill: null,
  strokeWidth: 1,
};

function mount(overlays: Overlay[] = [rect]) {
  const store = createPdfEditorStore();
  store.setState({
    model: { pages: [page], overlays },
    activePageId: page.id,
    selectedIds: overlays.map((o) => o.id),
  });
  const spacePan: boolean[] = [];
  const scrollerRef: { current: HTMLElement | null } = { current: null };
  const wrapper = ({ children }: { children: ReactNode }) => (
    <EditorStoreContext.Provider value={store}>{children}</EditorStoreContext.Provider>
  );
  renderHook(
    () =>
      useCanvasKeyboard({
        editorStore: store,
        scrollerRef,
        setSpacePan: (on) => spacePan.push(on),
        setPanning: () => undefined,
        panRef: { current: null },
      }),
    { wrapper },
  );
  return { store, spacePan, scrollerRef };
}

function readingSurface(overlays: Overlay[] = []) {
  const { store, scrollerRef } = mount(overlays);
  const column = attach(document.createElement("div"));
  column.dataset.shioriDocumentColumn = "";
  const toolbar = column.appendChild(document.createElement("div"));
  toolbar.dataset.shioriToolbarFlow = "";
  const zoom = toolbar.appendChild(document.createElement("button"));
  const main = column.appendChild(document.createElement("main"));
  const scroller = main.appendChild(document.createElement("div"));
  // Layout dimensions are unavailable in the test DOM.
  Object.defineProperties(scroller, {
    clientWidth: { value: 900 },
    clientHeight: { value: 600 },
    scrollHeight: { value: 4000 },
    scrollWidth: { value: 1200 },
  });
  scrollerRef.current = scroller;
  return { store, scroller, main, zoom };
}

function keydown(target: EventTarget, key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

function attach<T extends HTMLElement>(element: T): T {
  document.body.appendChild(element);
  return element;
}

function rectOf(store: PdfEditorStoreApi) {
  const overlay = store.getState().model.overlays.find((o) => o.id === rect.id);
  if (!overlay || !("rect" in overlay) || !overlay.rect) throw new Error("Missing annotation rectangle");
  return overlay.rect;
}

beforeAll(async () => {
  await i18n.changeLanguage("en");
});

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  useAppStore.setState({ overlayClipboard: [] });
});

describe("Undo from an edit notification", () => {
  let previous: PdfEditorStoreApi | null;

  function notices() {
    let current: ToastItem[] = [];
    subscribe((items) => {
      current = items;
    })();
    return current;
  }

  function clearNotices() {
    for (const item of notices()) toast.dismiss(item.id);
  }

  function placeRectangle() {
    const { store, scroller } = readingSurface();
    scroller.dataset.shioriPdfScroller = "";
    scroller.getBoundingClientRect = () => new window.DOMRect(40, 100, 914, 600);
    const sheet = scroller.appendChild(document.createElement("div"));
    sheet.dataset.shioriPageId = page.id;
    sheet.getBoundingClientRect = () => new window.DOMRect(-200, -100, 1224, 1584);
    store.getState().setScale(2);
    setActivePdfEditorStoreResolver(() => store);
    store.getState().setTool("rect");
    keydown(window, "Enter");
    expect(store.getState().model.overlays).toHaveLength(1);
    const offered = notices().find((item) => item.message === "Annotation placed");
    if (!offered?.action) throw new Error("Missing Undo for the placed rectangle");
    return { store, offered, click: offered.action.onClick };
  }

  test("Enter centers the rectangle in the visible part of the zoomed sheet", () => {
    const { store, click } = placeRectangle();
    // The 900 × 600 client area excludes the scrollbar. Its center
    // (490, 400) maps to (345, 542) in this page's PDF coordinates.
    expect(store.getState().model.overlays[0]).toMatchObject({
      pageId: page.id,
      rect: { x: 273, y: 494, w: 144, h: 96 },
    });
    act(click);
    expect(store.getState().model.overlays).toHaveLength(0);
  });

  test("Enter during a jump cannot silently edit an unmounted page", () => {
    const { store } = readingSurface();
    store.getState().setTool("rect");
    keydown(window, "Enter");
    expect(store.getState().model.overlays).toHaveLength(0);
    expect(store.getState().tool).toBe("rect");
    expect(notices().at(-1)?.message).toContain("Scroll");
  });

  beforeEach(() => {
    previous = activePdfEditorStore();
    clearNotices();
  });
  afterEach(() => {
    act(clearNotices);
    const restore = previous;
    setActivePdfEditorStoreResolver(restore ? () => restore : null);
  });

  test("only the latest edit offers Undo, and it works exactly once", () => {
    const view = render(<ToastHost />);
    const { store, click } = placeRectangle();
    const original = store.getState().model.overlays;
    keydown(window, "d", { ctrlKey: true });
    expect(store.getState().model.overlays).toHaveLength(2);
    expect(view.getByRole("status").textContent).toBe("Duplicated 1 annotation");
    expect(view.getAllByRole("button", { name: "Undo" })).toHaveLength(1);
    act(click);
    expect(store.getState().model.overlays).toHaveLength(2);
    fireEvent.click(view.getByRole("button", { name: "Undo" }));
    expect(store.getState().model.overlays).toEqual(original);
    expect(view.queryAllByRole("button", { name: "Undo" })).toHaveLength(0);
    keydown(window, "z", { ctrlKey: true });
    expect(store.getState().model.overlays).toHaveLength(0);
  });

  test("a late click cannot undo a subsequent nudge", () => {
    const { store, click } = placeRectangle();
    const original = store.getState().model.overlays;
    keydown(window, "ArrowRight", { shiftKey: true });
    expect(store.getState().model.overlays).not.toEqual(original);
    act(click);
    expect(store.getState().model.overlays).not.toEqual(original);
    expect(notices()).toHaveLength(0);
    keydown(window, "z", { ctrlKey: true });
    expect(store.getState().model.overlays).toEqual(original);
  });

  test("selection and zoom leave a valid Undo available", () => {
    const view = render(<ToastHost />);
    const { store } = placeRectangle();
    act(() => store.setState({ selectedIds: [], scale: 1.5 }));
    fireEvent.click(view.getByRole("button", { name: "Undo" }));
    expect(store.getState().model.overlays).toHaveLength(0);
  });

  test("opening a dialog retires Undo and preserves the saved file action", () => {
    const view = render(<ToastHost />);
    const { store, click } = placeRectangle();
    let shown = false;
    act(() => toast.showSaved("desktop", "/report.pdf", [
      { label: "Reveal", onClick: () => { shown = true; } },
    ]));
    const modal = render(<Modal title="Review" onClose={() => {}}>Review</Modal>);
    expect(view.queryAllByRole("button", { name: "Undo" })).toHaveLength(0);
    fireEvent.click(view.getByRole("button", { name: "Reveal" }));
    expect(shown).toBe(true);
    modal.unmount();
    act(click);
    expect(store.getState().model.overlays).toHaveLength(1);
  });

  test("leaving the active viewer retires a queued click for its document", () => {
    const { store, click } = placeRectangle();
    cleanup();
    const next = mount();
    setActivePdfEditorStoreResolver(() => next.store);
    act(click);
    expect(store.getState().model.overlays).toHaveLength(1);
    expect(next.store.getState().model.overlays).toEqual([rect]);
    expect(notices()).toHaveLength(0);
  });

  test("a dismissed or evicted action cannot reverse a later decision", () => {
    const { offered, click, store } = placeRectangle();
    toast.dismiss(offered.id);
    act(click);
    expect(store.getState().model.overlays).toHaveLength(1);
    keydown(window, "d", { ctrlKey: true });
    const duplicate = notices().at(-1)?.action;
    if (!duplicate) throw new Error("Missing Undo for the duplicate");
    for (const text of ["One", "Two", "Three", "Four"]) toast.show(text);
    act(duplicate.onClick);
    expect(store.getState().model.overlays).toHaveLength(2);
  });

  test("a PDF's only page cannot be deleted from the thumbnail or its menu", async () => {
    const { store, offered } = placeRectangle();
    store.setState({ activePageId: null });
    const view = render(
      <EditorStoreContext.Provider value={store}>
        <VirtuosoMockContext.Provider value={{ viewportHeight: 600, itemHeight: 260 }}>
          <Thumbnails doc={fakePdfDocument()} onInsertPdfPages={() => undefined} embedded />
        </VirtuosoMockContext.Provider>
      </EditorStoreContext.Provider>,
    );
    const thumb = await waitFor(() => {
      const found = view.container.querySelector("[data-thumb-page-id]");
      if (!found) throw new Error("No thumbnail");
      return found;
    });
    act(() => store.setState({ activePageId: page.id }));
    const button = view.getByTitle("Delete");
    fireEvent.click(button);
    fireEvent.contextMenu(thumb, { clientX: 20, clientY: 20 });
    const item = view.getByRole("menuitem", { name: "Delete" });
    expect([button.matches(":disabled"), item.matches(":disabled")]).toEqual([true, true]);
    fireEvent.keyDown(view.getByRole("menu"), { key: "End" });
    expect(document.activeElement?.textContent).toBe("Duplicate");
    expect(store.getState().model.pages).toHaveLength(1);
    expect(notices().map((notice) => notice.message)).toEqual([offered.message]);
  });
});

describe("canvas keyboard", () => {
  test("reading keys reach the PDF from open and Skip to document, retaining overlap", () => {
    const { main, scroller } = readingSurface();
    expect(keydown(document.body, "PageDown").defaultPrevented).toBe(true);
    expect(scroller.scrollTop).toBe(525);
    keydown(document.body, "PageDown", { repeat: true });
    expect(scroller.scrollTop).toBe(1050);
    keydown(main, "PageUp");
    expect(scroller.scrollTop).toBe(525);
    keydown(main, "End");
    expect(scroller.scrollTop).toBe(3400);
    keydown(main, "ArrowUp");
    expect(scroller.scrollTop).toBe(3360);
    keydown(main, "ArrowRight");
    expect(scroller.scrollLeft).toBe(40);
    keydown(document.body, "Home");
    expect(scroller.scrollTop).toBe(0);
    expect(scroller.scrollLeft).toBe(40);
  });

  test("a click on Zoom allows reading while keyboard focus and other panes own their keys", () => {
    const { scroller, zoom } = readingSurface();
    const sidePane = attach(document.createElement("div"));
    const link = scroller.appendChild(document.createElement("a"));
    const input = attach(document.createElement("input"));
    for (const target of [zoom, sidePane, scroller, link, input]) {
      expect(keydown(target, "PageDown").defaultPrevented).toBe(false);
    }
    expect(scroller.scrollTop).toBe(0);
    act(() => {
      zoom.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      zoom.focus();
    });
    keydown(zoom, "PageDown");
    expect(scroller.scrollTop).toBe(525);
    expect(document.activeElement).toBe(zoom);
  });

  test("navigation leaves shortcuts, composition, pan, modal and claimed keys alone", () => {
    const { scroller } = readingSurface();
    for (const init of [
      { ctrlKey: true },
      { metaKey: true },
      { altKey: true },
      { shiftKey: true },
      { isComposing: true },
    ]) {
      expect(keydown(document.body, "End", init).defaultPrevented).toBe(false);
    }
    document.body.addEventListener("keydown", (e) => e.preventDefault(), { once: true });
    keydown(document.body, "End");
    keydown(document.body, " ", { code: "Space" });
    keydown(document.body, "PageDown");
    fireEvent.keyUp(document.body, { code: "Space" });
    const modal = attach(document.createElement("div"));
    modal.setAttribute("aria-modal", "true");
    keydown(document.body, "End");
    expect(scroller.scrollTop).toBe(0);
  });

  test("arrows move an annotation first and scroll when it is locked", () => {
    const { store, scroller } = readingSurface([rect]);
    keydown(document.body, "ArrowRight");
    expect(rectOf(store).x).toBe(rect.rect.x + 1);
    expect(scroller.scrollLeft).toBe(0);
    act(() => store.getState().undo());
    act(() => {
      store.setState({
        model: { pages: [page], overlays: [{ ...rect, locked: true }] },
        selectedIds: [rect.id],
      });
    });
    keydown(document.body, "ArrowDown");
    expect(scroller.scrollTop).toBe(40);
    expect(store.getState().redoStack).toHaveLength(1);
  });

  test("a key a focused widget already handled does not also nudge the selection", () => {
    const { store } = mount();
    const rail = attach(document.createElement("div"));
    rail.tabIndex = 0;
    rail.addEventListener("keydown", (e) => e.preventDefault());

    keydown(rail, "ArrowDown");

    expect(rectOf(store)).toEqual(rect.rect);
    expect(store.getState().undoStack).toHaveLength(0);
  });

  test("arrows on the thumbnail rail at its first or last page do not nudge the selection", () => {
    const { store } = mount();
    const second: PageModel = { ...page, id: "p2" };
    store.setState({ model: { pages: [page, second], overlays: [rect] }, activePageId: second.id });
    const view = render(
      <EditorStoreContext.Provider value={store}>
        <VirtuosoMockContext.Provider value={{ viewportHeight: 600, itemHeight: 260 }}>
          <Thumbnails doc={fakePdfDocument()} onInsertPdfPages={() => undefined} embedded />
        </VirtuosoMockContext.Provider>
      </EditorStoreContext.Provider>,
    );
    const rail = view.container.querySelector<HTMLElement>(".shioriThumbsRail")!;

    for (const [activePageId, key] of [[second.id, "ArrowDown"], [page.id, "ArrowUp"]] as const) {
      act(() => store.setState({ activePageId }));
      act(() => {
        fireEvent.keyDown(rail, { key });
        fireEvent.keyUp(rail, { key });
      });

      expect(rectOf(store)).toEqual(rect.rect);
      expect(store.getState().undoStack).toHaveLength(0);
    }
  });

  test("Enter and Space on a button reached by Tab press the button, not the canvas", () => {
    const { store, spacePan } = mount([]);
    store.setState({ tool: "text" });
    const button = attach(document.createElement("button"));
    keydown(window, "Tab");
    act(() => button.focus());

    const enter = keydown(button, "Enter");
    const space = keydown(button, " ", { code: "Space" });

    expect(store.getState().model.overlays).toHaveLength(0);
    expect(enter.defaultPrevented).toBe(false);
    expect(space.defaultPrevented).toBe(false);
    expect(spacePan).toEqual([]);
  });

  test("arrows on a selection that cannot move leave history and scrolling alone", () => {
    const contentText: Overlay = {
      type: "contentText",
      id: rect.id,
      pageId: page.id,
      rect: rect.rect,
      coverRects: [rect.rect],
      originalText: "old",
      text: "new",
      fontSize: 12,
      color: "#000000",
      bold: false,
      align: "left",
      fontFamily: "sans",
      backgroundColor: "#ffffff",
    };
    for (const pinned of [{ ...rect, locked: true }, contentText]) {
      cleanup();
      const { store } = mount([pinned]);
      store.getState().addOverlay({ ...rect, id: "undone" });
      store.getState().undo();
      store.getState().setSelected([rect.id]);

      const arrow = keydown(window, "ArrowDown");

      expect(arrow.defaultPrevented).toBe(false);
      expect(rectOf(store)).toEqual(rect.rect);
      expect(store.getState().undoStack).toHaveLength(0);
      expect(store.getState().redoStack).toHaveLength(1);
    }
  });

  test("Cmd+V pastes the annotations another tab copied", () => {
    const other = createPdfEditorStore();
    other.setState({
      model: { pages: [{ ...page, id: "other-page" }], overlays: [{ ...rect, pageId: "other-page" }] },
      selectedIds: [rect.id],
    });
    other.getState().copySelected();
    const { store } = mount([]);

    const paste = keydown(window, "v", { metaKey: true });

    expect(paste.defaultPrevented).toBe(true);
    expect(store.getState().model.overlays).toMatchObject([{ type: "rect", pageId: page.id }]);
  });

  test("a nudge after the window lost focus mid-hold is its own undo step", () => {
    const { store } = mount();
    keydown(window, "ArrowDown");
    // Cmd+Tab away with the key down: the keyup goes to another app.
    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    act(() => store.getState().undo());
    expect(store.getState().redoStack).toHaveLength(1);

    keydown(window, "ArrowRight");

    expect(rectOf(store)).toEqual({ ...rect.rect, x: rect.rect.x + 1 });
    expect(store.getState().redoStack).toHaveLength(0);
    act(() => store.getState().undo());
    expect(rectOf(store)).toEqual(rect.rect);
  });

  test("a button focused by a click still leaves Space to pan", () => {
    const { spacePan } = mount([]);
    const button = attach(document.createElement("button"));
    act(() => {
      button.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      button.focus();
    });

    const space = keydown(button, " ", { code: "Space" });

    expect(spacePan).toEqual([true]);
    expect(space.defaultPrevented).toBe(true);
  });
});
