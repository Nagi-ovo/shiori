import "../../test/setupDom";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import type { ReactNode } from "react";
import i18n from "../../i18n";
import type { PageModel } from "../../pdf/model/types";
import {
  createPdfEditorStore,
  EditorStoreContext,
  useAppStore,
} from "../store/store";
import { subscribe, toast, type ToastItem } from "../toast";
import { useCanvasKeyboard } from "./useCanvasKeyboard";

const page: PageModel = {
  id: "p1",
  sourceIndex: -1,
  blank: true,
  rotation: 0,
  widthPt: 612,
  heightPt: 792,
};

function clearNotices() {
  let current: ToastItem[] = [];
  subscribe((items) => {
    current = items;
  })();
  for (const item of current) toast.dismiss(item.id);
}

function attach<T extends HTMLElement>(element: T): T {
  document.body.appendChild(element);
  return element;
}

function keydown(
  target: EventTarget,
  key: string,
  init: KeyboardEventInit = {},
): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

function setupPlacementSurface() {
  const store = createPdfEditorStore();
  store.setState({
    model: { pages: [page], overlays: [] },
    activePageId: page.id,
    selectedIds: [],
  });
  const column = attach(document.createElement("div"));
  column.dataset.shioriDocumentColumn = "";
  const main = column.appendChild(document.createElement("main"));
  const scroller = main.appendChild(document.createElement("div"));
  scroller.dataset.shioriPdfScroller = "";
  Object.defineProperties(scroller, {
    clientWidth: { value: 900 },
    clientHeight: { value: 600 },
  });
  scroller.getBoundingClientRect = () => new window.DOMRect(40, 100, 900, 600);
  const sheet = scroller.appendChild(document.createElement("div"));
  sheet.dataset.shioriPageId = page.id;
  sheet.getBoundingClientRect = () => new window.DOMRect(40, 100, 612, 792);

  const scrollerRef: { current: HTMLElement | null } = { current: scroller };
  const wrapper = ({ children }: { children: ReactNode }) => (
    <EditorStoreContext.Provider value={store}>
      {children}
    </EditorStoreContext.Provider>
  );
  const { rerender } = renderHook(
    () =>
      useCanvasKeyboard({
        editorStore: store,
        scrollerRef,
        setSpacePan: () => undefined,
        setPanning: () => undefined,
        panRef: { current: null },
      }),
    { wrapper },
  );
  return { store, rerender };
}

beforeAll(async () => {
  await i18n.changeLanguage("en");
});

afterEach(() => {
  act(clearNotices);
  cleanup();
  document.body.replaceChildren();
  useAppStore.setState({ overlayClipboard: [] });
});

describe("held-Enter repeat guard (12e.50)", () => {
  test("one physical Enter places one annotation and blocks repeats until release or fresh Enter", () => {
    const { store, rerender } = setupPlacementSurface();
    store.getState().setTool("rect");

    expect(keydown(window, "Enter").defaultPrevented).toBe(true);
    expect(keydown(window, "Enter", { repeat: true }).defaultPrevented).toBe(true);
    expect(keydown(window, "Enter", { repeat: true }).defaultPrevented).toBe(true);
    expect(store.getState().model.overlays).toHaveLength(1);

    // One Undo removes the single placed annotation cleanly.
    act(() => store.getState().undo());
    expect(store.getState().model.overlays).toHaveLength(0);

    // A fresh non-repeat Enter after a missed keyup clears the latch and places again.
    expect(keydown(window, "Enter").defaultPrevented).toBe(true);
    expect(store.getState().model.overlays).toHaveLength(1);

    // Capturing keyup clears the latch even when a descendant swallows keyup.
    const textarea = attach(document.createElement("textarea"));
    textarea.addEventListener("keyup", (e) => e.stopPropagation());
    let observedRepeat = false;
    textarea.addEventListener("keydown", () => {
      observedRepeat = true;
    });
    textarea.focus();

    // Still held from placement: repeat is prevented while propagation stays intact.
    rerender(); // A render during the press must not release the guard.
    const blockedRepeat = keydown(textarea, "Enter", { repeat: true });
    expect(blockedRepeat.defaultPrevented).toBe(true);
    expect(observedRepeat).toBe(true);

    // Release Enter inside a descendant that stops keyup propagation.
    act(() => {
      textarea.dispatchEvent(
        new KeyboardEvent("keyup", { key: "Enter", bubbles: true }),
      );
    });
    // Deliberate fresh Enter and repeat typing inside the text editor are untouched.
    expect(keydown(textarea, "Enter").defaultPrevented).toBe(false);
    expect(keydown(textarea, "Enter", { repeat: true }).defaultPrevented).toBe(false);
  });

  test("sets held flag only when placement handled Enter and clears on blur, leaving IME and modals alone", () => {
    const { store } = setupPlacementSurface();

    // Select tool does not handle Enter, so repeats on a textarea are never armed.
    store.getState().setTool("select");
    expect(keydown(window, "Enter").defaultPrevented).toBe(false);
    const textarea = attach(document.createElement("textarea"));
    textarea.focus();
    expect(keydown(textarea, "Enter", { repeat: true }).defaultPrevented).toBe(false);

    // Text placement arms the latch; IME composition and open dialogs remain untouched.
    store.getState().setTool("text");
    expect(keydown(document.body, "Enter").defaultPrevented).toBe(true);
    expect(store.getState().model.overlays).toHaveLength(1);
    expect(
      keydown(textarea, "Enter", { repeat: true, isComposing: true })
        .defaultPrevented,
    ).toBe(false);

    const modal = attach(document.createElement("div"));
    modal.setAttribute("aria-modal", "true");
    expect(keydown(modal, "Enter", { repeat: true }).defaultPrevented).toBe(false);
    expect(keydown(modal, "Enter").defaultPrevented).toBe(false);
    modal.remove();
    expect(keydown(textarea, "Enter", { repeat: true }).defaultPrevented).toBe(false);
    expect(keydown(document.body, "Enter").defaultPrevented).toBe(true);

    // Window blur clears the held flag so subsequent repeat typing works.
    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    expect(keydown(textarea, "Enter", { repeat: true }).defaultPrevented).toBe(false);
  });
});
