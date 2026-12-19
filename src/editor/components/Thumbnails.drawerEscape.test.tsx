import "../../test/setupDom";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { VirtuosoMockContext } from "react-virtuoso";
import i18n from "../../i18n";
import { fakePdfDocument } from "../../test/fakePdfEngine";
import {
  createPdfEditorStore,
  EditorStoreContext,
  useAppStore,
  useEditorStore,
  type PdfEditorStoreApi,
} from "../store/store";
import { Modal } from "./Modal";
import { Thumbnails } from "./Thumbnails";

const originalMatchMedia = window.matchMedia;
const originalIntersectionObserver = Object.getOwnPropertyDescriptor(
  globalThis,
  "IntersectionObserver",
);

function seedStore(): PdfEditorStoreApi {
  const store = createPdfEditorStore();
  store.setState({
    model: {
      pages: [
        { id: "p1", sourceIndex: 0, rotation: 0, widthPt: 612, heightPt: 792 },
        { id: "p2", sourceIndex: 1, rotation: 0, widthPt: 612, heightPt: 792 },
      ],
      overlays: [],
    },
    activePageId: null,
    showThumbs: false,
  });
  return store;
}

function PhonePagesHarness({
  store,
  showModal = false,
  onCloseModal = () => undefined,
}: {
  store: PdfEditorStoreApi;
  showModal?: boolean;
  onCloseModal?: () => void;
}) {
  return (
    <EditorStoreContext.Provider value={store}>
      <VirtuosoMockContext.Provider value={{ viewportHeight: 600, itemHeight: 260 }}>
        <PhonePagesInner showModal={showModal} onCloseModal={onCloseModal} />
      </VirtuosoMockContext.Provider>
    </EditorStoreContext.Provider>
  );
}

function PhonePagesInner({
  showModal,
  onCloseModal,
}: {
  showModal: boolean;
  onCloseModal: () => void;
}) {
  const showThumbs = useEditorStore((s) => s.showThumbs);
  const setShowThumbs = useEditorStore((s) => s.setShowThumbs);
  return (
    <div id="shiori-document-panel-phone">
      <div data-shiori-toolbar="">
        <button
          type="button"
          data-tool="thumbs"
          aria-expanded={showThumbs}
          onClick={() => setShowThumbs(!showThumbs)}
        >
          Pages
        </button>
      </div>
      {showThumbs ? (
        <Thumbnails
          doc={fakePdfDocument()}
          onInsertPdfPages={() => undefined}
        />
      ) : null}
      {showModal ? (
        <Modal title="Export" onClose={onCloseModal}>
          <button type="button">Confirm</button>
        </Modal>
      ) : null}
    </div>
  );
}

beforeAll(async () => {
  await i18n.changeLanguage("en");
});

beforeEach(() => {
  window.matchMedia = (query) => ({
    ...originalMatchMedia.call(window, query),
    matches: query.includes("max-width"),
  });
  globalThis.IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() { return []; }
    readonly root = null;
    readonly rootMargin = "";
    readonly thresholds = [];
  };
  useAppStore.setState({ showFind: false });
});

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  window.matchMedia = originalMatchMedia;
  if (originalIntersectionObserver) {
    Object.defineProperty(globalThis, "IntersectionObserver", originalIntersectionObserver);
  } else {
    Reflect.deleteProperty(globalThis, "IntersectionObserver");
  }
  useAppStore.setState({ showFind: false });
});

describe("phone Pages panel Escape dismissal (12h)", () => {
  test("Escape dismisses the phone Pages panel, swallows the event, and restores launcher focus", async () => {
    const store = seedStore();
    const view = render(<PhonePagesHarness store={store} />);
    const launcher = view.getByRole("button", { name: "Pages" });
    launcher.focus();
    fireEvent.click(launcher);

    expect(view.getByRole("complementary", { name: "Pages" })).toBeTruthy();
    const closeBtn = view.getByRole("button", { name: "Close" });
    closeBtn.focus();

    const leaked = mock(() => undefined);
    window.addEventListener("keydown", leaked);
    try {
      fireEvent.keyDown(window, { key: "Escape" });
      expect(view.queryByRole("complementary", { name: "Pages" })).toBeNull();
      expect(leaked).not.toHaveBeenCalled();
      await waitFor(() => expect(document.activeElement === launcher).toBe(true));

      // Reopen and dismiss via the Close button: focus also returns to the launcher.
      // Pointer activation on WebKit can leave focus on another control.
      const unrelated = document.body.appendChild(document.createElement("button"));
      unrelated.focus();
      fireEvent.click(launcher);
      fireEvent.click(view.getByRole("button", { name: "Close" }));
      expect(view.queryByRole("complementary", { name: "Pages" })).toBeNull();
      await waitFor(() => expect(document.activeElement === launcher).toBe(true));
    } finally {
      window.removeEventListener("keydown", leaked);
    }
  });

  test("Escape closes nested Add pages and page context menus before closing the Pages panel", async () => {
    const store = seedStore();
    const view = render(<PhonePagesHarness store={store} />);
    const launcher = view.getByRole("button", { name: "Pages" });
    launcher.focus();
    fireEvent.click(launcher);

    // 1. Nested Add pages menu: first Escape closes only the menu.
    const addPages = view.getByRole("button", { name: "Add pages" });
    fireEvent.click(addPages);
    expect(view.getByRole("menu", { name: "Add pages" })).toBeTruthy();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(view.queryByRole("menu", { name: "Add pages" })).toBeNull();
    expect(view.getByRole("complementary", { name: "Pages" })).toBeTruthy();
    await waitFor(() => expect(document.activeElement === addPages).toBe(true));

    // 2. Nested page context menu: first Escape closes only the context menu.
    const thumb = await waitFor(() => {
      const node = view.container.querySelector<HTMLElement>("[data-thumb-page-id]");
      if (!node) throw new Error("Missing thumbnail");
      return node;
    });
    fireEvent.contextMenu(thumb, { clientX: 20, clientY: 20 });
    expect(view.getByRole("menu", { name: "Page actions" })).toBeTruthy();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(view.queryByRole("menu", { name: "Page actions" })).toBeNull();
    expect(view.getByRole("complementary", { name: "Pages" })).toBeTruthy();

    // 3. Final Escape closes the Pages panel and returns focus to its launcher.
    fireEvent.keyDown(window, { key: "Escape" });
    expect(view.queryByRole("complementary", { name: "Pages" })).toBeNull();
    await waitFor(() => expect(document.activeElement === launcher).toBe(true));
  });

  test("Escape leaves the Pages panel open while a dialog, non-stack modal, or active editing owns Escape", async () => {
    const store = seedStore();
    let modalClosed = false;
    const view = render(
      <PhonePagesHarness
        store={store}
        showModal={false}
        onCloseModal={() => {
          modalClosed = true;
        }}
      />,
    );
    const launcher = view.getByRole("button", { name: "Pages" });
    launcher.focus();
    fireEvent.click(launcher);

    // Stacked Modal closes first; Pages panel stays open.
    view.rerender(
      <PhonePagesHarness
        store={store}
        showModal
        onCloseModal={() => {
          modalClosed = true;
        }}
      />,
    );
    fireEvent.keyDown(window, { key: "Escape" });
    expect(modalClosed).toBe(true);
    expect(view.getByRole("complementary", { name: "Pages" })).toBeTruthy();
    view.rerender(<PhonePagesHarness store={store} showModal={false} />);

    // Non-stack aria-modal dialog (like WorkspaceSwitcher) blocks Pages drawer dismissal.
    const switcher = document.createElement("div");
    switcher.setAttribute("role", "dialog");
    switcher.setAttribute("aria-modal", "true");
    document.body.appendChild(switcher);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(view.getByRole("complementary", { name: "Pages" })).toBeTruthy();
    switcher.remove();

    // Active overlay editing or focused textarea keeps Pages panel open on Escape.
    act(() => store.setState({ editingOverlayId: "text-1" }));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(view.getByRole("complementary", { name: "Pages" })).toBeTruthy();
    act(() => store.setState({ editingOverlayId: null }));

    const field = document.createElement("textarea");
    document.body.appendChild(field);
    field.focus();
    fireEvent.keyDown(field, { key: "Escape" });
    expect(view.getByRole("complementary", { name: "Pages" })).toBeTruthy();
    field.remove();

    // IME composition leaves Pages panel open.
    fireEvent.keyDown(window, { key: "Escape", isComposing: true });
    expect(view.getByRole("complementary", { name: "Pages" })).toBeTruthy();

    // Once nothing is above it, Escape closes the Pages panel and restores focus.
    fireEvent.keyDown(window, { key: "Escape" });
    expect(view.queryByRole("complementary", { name: "Pages" })).toBeNull();
    await waitFor(() => expect(document.activeElement === launcher).toBe(true));
  });
});
