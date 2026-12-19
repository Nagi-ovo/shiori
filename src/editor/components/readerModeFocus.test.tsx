import "../../test/setupDom";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { useRef } from "react";
import i18n from "../../i18n";
import { useAppShortcuts } from "../../App/hooks/useAppShortcuts";
import { MobilePdfChromeToggle } from "../../App/render/MobilePdfChromeToggle";
import {
  createPdfEditorStore,
  EditorStoreContext,
  useAppStore,
  useEditorStore,
  type PdfEditorStoreApi,
} from "../store/store";
import { Modal } from "./Modal";
import { TopBar } from "./TopBar";
import {
  useReaderModeToggle,
  useReaderModeFocus,
} from "./readerModeFocus";

const originalMatchMedia = window.matchMedia;
const originalObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
let compactWidth = 304;
let isMobileViewport = false;
const measurements = new Set<() => void>();

class TestResizeObserver implements ResizeObserver {
  private readonly callback: ResizeObserverCallback;
  private readonly targets = new Set<Element>();
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
  }
  private readonly measure = () => {
    this.callback(
      Array.from(this.targets, (target) => ({
        target,
        contentRect: new window.DOMRectReadOnly(0, 0, compactWidth, 48),
        contentBoxSize: [],
        borderBoxSize: [],
        devicePixelContentBoxSize: [],
      })),
      this,
    );
  };
  observe(target: Element) {
    this.targets.add(target);
    measurements.add(this.measure);
    this.measure();
  }
  unobserve(target: Element) {
    this.targets.delete(target);
  }
  disconnect() {
    measurements.delete(this.measure);
    this.targets.clear();
  }
}

function ReaderShellHarness({
  store,
  mobile,
}: {
  store: PdfEditorStoreApi;
  mobile: boolean;
}) {
  return (
    <EditorStoreContext.Provider value={store}>
      <ReaderShellInner mobile={mobile} />
    </EditorStoreContext.Provider>
  );
}

function ReaderShellInner({ mobile }: { mobile: boolean }) {
  useAppShortcuts({ beginPageMerge: () => async () => false });
  const readerMode = useEditorStore((s) => s.readerMode);
  const setReaderMode = useEditorStore((s) => s.setReaderMode);
  const toggleReaderMode = useReaderModeToggle();
  const exitRef = useRef<HTMLButtonElement | null>(null);
  useReaderModeFocus({ readerMode, isMobile: mobile, exitButtonRef: exitRef });

  return (
    <div id="shiori-document-panel-tab-1">
      {readerMode ? null : mobile ? (
        <TopBar
          fileName="report.pdf"
          meta="10 pp"
          navigatorOpen={false}
          onGoHome={() => undefined}
          onOpenSettings={() => undefined}
          onOpenShortcuts={() => undefined}
          onOpenExport={() => undefined}
          onToggleThumbs={() => undefined}
          onToggleOutline={() => undefined}
          onFind={() => undefined}
        />
      ) : (
        <div data-shiori-toolbar-flow="">
          <button
            type="button"
            data-tool="reader"
            onClick={(event) => toggleReaderMode(event.currentTarget)}
          >
            Reader mode
          </button>
        </div>
      )}
      <main tabIndex={-1} data-testid="main-doc">
        <div data-testid="scroller" style={{ height: 400, overflow: "auto" }} />
      </main>
      <div role="status" aria-live="polite">
        {readerMode ? i18n.t("nav.readerModeEntered", { action: i18n.t(mobile ? "nav.pdfChromeExpand" : "nav.readerModeExit") }) : ""}
      </div>
      {readerMode ? (
        mobile ? (
          <MobilePdfChromeToggle
            collapsed
            fixed
            buttonRef={exitRef}
            onClick={() => setReaderMode(false)}
          />
        ) : (
          <button
            ref={exitRef}
            type="button"
            aria-label={i18n.t("nav.readerModeExit")}
            aria-keyshortcuts="Escape"
            onClick={() => setReaderMode(false)}
          >
            Exit
          </button>
        )
      ) : null}
    </div>
  );
}

beforeAll(async () => {
  await i18n.changeLanguage("en");
});

beforeEach(() => {
  compactWidth = 304;
  isMobileViewport = false;
  window.matchMedia = (query) => ({
    ...originalMatchMedia.call(window, query),
    matches: isMobileViewport && query.includes("max-width"),
  });
  globalThis.ResizeObserver = TestResizeObserver;
  useAppStore.setState({ showFind: false });
});

afterEach(() => {
  cleanup();
  measurements.clear();
  document.body.replaceChildren();
  window.matchMedia = originalMatchMedia;
  if (originalObserver) {
    Object.defineProperty(globalThis, "ResizeObserver", originalObserver);
  } else {
    Reflect.deleteProperty(globalThis, "ResizeObserver");
  }
  useAppStore.setState({ showFind: false });
});

describe("Reader mode focus restoration (12g)", () => {
  test("desktop entry focuses the floating exit without moving scroll and restores focus on button or Escape", () => {
    const store = createPdfEditorStore();
    const view = render(<ReaderShellHarness store={store} mobile={false} />);
    const scroller = view.getByTestId("scroller");
    scroller.scrollTop = 240;

    const trigger = view.getByRole("button", { name: "Reader mode" });
    trigger.focus();
    fireEvent.click(trigger);

    const exit = view.getByRole("button", { name: "Exit reader mode" });
    expect(document.activeElement === exit).toBe(true);
    expect(scroller.scrollTop).toBe(240);
    expect(view.getByRole("status").textContent).toContain("Escape");

    // Exit via floating button restores focus to the Reader mode trigger.
    fireEvent.click(exit);
    expect(document.activeElement === view.getByRole("button", { name: "Reader mode" })).toBe(true);
    expect(scroller.scrollTop).toBe(240);

    // Re-enter and exit via Escape restores focus to the Reader mode trigger.
    fireEvent.click(view.getByRole("button", { name: "Reader mode" }));
    expect(document.activeElement === view.getByRole("button", { name: "Exit reader mode" })).toBe(true);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(store.getState().readerMode).toBe(false);
    expect(document.activeElement === view.getByRole("button", { name: "Reader mode" })).toBe(true);
  });

  test("compact inline Reader button and phone More menu both focus exit and restore initiating controls", async () => {
    isMobileViewport = true;
    compactWidth = 520; // Wide compact bar: Reader mode is inline.
    const store = createPdfEditorStore();
    const view = render(<ReaderShellHarness store={store} mobile />);

    const inlineReader = view.getByRole("button", { name: "Reader mode" });
    inlineReader.focus();
    fireEvent.click(inlineReader);

    const mobileExit = view.getByRole("button", { name: "Show toolbar" });
    expect(document.activeElement === mobileExit).toBe(true);
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() =>
      expect(document.activeElement === view.getByRole("button", { name: "Reader mode" })).toBe(true),
    );

    // Phone width (320 px): Reader mode lives inside More tools.
    act(() => {
      compactWidth = 304;
      for (const m of measurements) m();
    });
    fireEvent.click(view.getByRole("button", { name: "More tools" }));
    fireEvent.click(view.getByRole("menuitem", { name: "Reader mode" }));
    expect(document.activeElement === view.getByRole("button", { name: "Show toolbar" })).toBe(true);

    fireEvent.click(view.getByRole("button", { name: "Show toolbar" }));
    await waitFor(() =>
      expect(document.activeElement === view.getByRole("button", { name: "More tools" })).toBe(true),
    );
  });

  test("respects custom shortcuts, active overlay editing, Find, and open modals", () => {
    const store = createPdfEditorStore();
    const view = render(<ReaderShellHarness store={store} mobile={false} />);
    const main = view.getByTestId("main-doc");
    main.focus();

    // A custom listener that prevents Cmd+\ keeps Reader mode closed.
    const customShortcut = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.key === "\\") e.preventDefault();
    };
    window.addEventListener("keydown", customShortcut, true);
    fireEvent.keyDown(main, { key: "\\", ctrlKey: true });
    expect(store.getState().readerMode).toBe(false);
    window.removeEventListener("keydown", customShortcut, true);

    // Unintercepted Ctrl+\ enters Reader mode and focuses floating exit.
    fireEvent.keyDown(main, { key: "\\", ctrlKey: true });
    expect(store.getState().readerMode).toBe(true);
    expect(document.activeElement === view.getByRole("button", { name: "Exit reader mode" })).toBe(true);

    fireEvent.keyDown(window, { key: "\\", ctrlKey: true, repeat: true });
    expect(store.getState().readerMode).toBe(true);

    // Active overlay editing blocks Escape from leaving Reader mode.
    act(() => store.setState({ editingOverlayId: "overlay-1" }));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(store.getState().readerMode).toBe(true);
    act(() => store.setState({ editingOverlayId: null }));

    // Open Find panel blocks Escape from leaving Reader mode.
    act(() => useAppStore.setState({ showFind: true }));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(store.getState().readerMode).toBe(true);
    act(() => useAppStore.setState({ showFind: false }));

    // Open Modal blocks Escape from leaving Reader mode.
    const modal = render(<Modal title="Info" onClose={() => undefined}>Body</Modal>);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(store.getState().readerMode).toBe(true);
    modal.unmount();

    // Now Escape leaves Reader mode and restores focus to <main>.
    fireEvent.keyDown(window, { key: "Escape" });
    expect(store.getState().readerMode).toBe(false);
    expect(document.activeElement === main).toBe(true);
  });
});
