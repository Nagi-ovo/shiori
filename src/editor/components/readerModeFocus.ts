import { useCallback, useLayoutEffect, useRef, type RefObject } from "react";
import { useEditorStoreApi, type PdfEditorStoreApi } from "../store/store";
import { isEditableKeyboardTarget } from "./overlays/overlayPointer";
import { isModalOpen } from "./useModalFocus";

type Opener = {
  element: HTMLElement | null;
  tool: string | undefined;
  tab: string | undefined;
  scrollTop: number;
  clampedTop?: number;
};

// Tabs can be switched while in Reader. A different document must never
// consume this document's return target.
const openers = new WeakMap<PdfEditorStoreApi, Opener>();

function scroller() {
  return document.querySelector<HTMLElement>("[data-shiori-pdf-scroller]");
}

export function useReaderModeToggle() {
  const editor = useEditorStoreApi();
  return useCallback((trigger: Element | null = document.activeElement) => {
    const state = editor.getState();
    if (!state.readerMode) {
      // Pointer activation on WebKit may leave focus on the old control.
      const element = trigger instanceof HTMLElement && trigger !== document.body
        ? trigger : null;
      openers.set(editor, {
        element,
        tool: element?.closest<HTMLElement>("[data-tool]")?.dataset.tool,
        tab: element?.closest<HTMLElement>("[data-tab-id]")?.dataset.tabId,
        scrollTop: scroller()?.scrollTop ?? 0,
      });
    }
    state.toggleReaderMode();
  }, [editor]);
}

function restoreFocus(opener: Opener) {
  if (isModalOpen() || isEditableKeyboardTarget(document.activeElement)) return;
  const { element, tool, tab } = opener;
  if (element?.isConnected && !element.matches(":disabled") &&
      !element.closest("[inert], [hidden], [aria-hidden=true]")) {
    element.focus({ preventScroll: true });
    return;
  }
  const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>(
    "[data-shiori-toolbar] button:not(:disabled), [data-shiori-toolbar-flow] button:not(:disabled)",
  ));
  const tabButton = tab ? Array.from(document.querySelectorAll<HTMLElement>("[data-tab-id]"))
    .find((slot) => slot.dataset.tabId === tab)?.querySelector<HTMLElement>(
      element?.classList.contains("shioriTabClose") ? ".shioriTabClose" : '[role="tab"]',
    ) : undefined;
  const label = element?.getAttribute("aria-label");
  const target = tabButton
    ?? buttons.find((button) => tool ? button.dataset.tool === tool
      : label && button.getAttribute("aria-label") === label)
    ?? buttons.find((button) => button.dataset.tool === "more")
    ?? buttons.find((button) => button.dataset.tool === "reader")
    ?? document.querySelector("main");
  target?.focus({ preventScroll: true });
}

export function useReaderModeFocus({
  readerMode, isMobile, exitButtonRef,
}: {
  readerMode: boolean;
  isMobile: boolean;
  exitButtonRef: RefObject<HTMLButtonElement | null>;
}) {
  const editor = useEditorStoreApi();
  const previous = useRef({ editor, readerMode, isMobile });
  useLayoutEffect(() => {
    const last = previous.current;
    previous.current = { editor, readerMode, isMobile };
    const entering = last.editor === editor && !last.readerMode && readerMode;
    const opener = openers.get(editor);
    const viewport = scroller();
    if (readerMode) {
      // Expanding the viewport near the end can clamp scrollTop. Remember
      // that adjustment only, never undo navigation made while reading.
      if (entering && opener && viewport && viewport.scrollTop < opener.scrollTop) {
        opener.clampedTop = viewport.scrollTop;
      }
      if (!isModalOpen() && (entering ||
          (last.isMobile !== isMobile && document.activeElement === document.body))) {
        exitButtonRef.current?.focus({ preventScroll: true });
      }
      return;
    }
    if (last.editor !== editor || !last.readerMode || !opener) return;
    openers.delete(editor);
    if (viewport && viewport.scrollTop === opener.clampedTop) {
      viewport.scrollTop = opener.scrollTop;
    }
    // The compact row measures in a layout effect. Before its second
    // render only More exists, even when Reader will be inline.
    if (document.querySelector(".shioriCompactBar:not([data-compact-measured])")) {
      const frame = window.requestAnimationFrame(() => {
        if (document.activeElement === document.body) restoreFocus(opener);
      });
      return () => window.cancelAnimationFrame(frame);
    }
    restoreFocus(opener);
  }, [editor, exitButtonRef, isMobile, readerMode]);
}
