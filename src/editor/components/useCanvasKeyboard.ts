import { useEffect, useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { nanoid } from "nanoid";
import {
  useAppStore,
  useEditorStore,
  type PdfEditorStoreApi,
} from "../store/store";
import { toast } from "../toast";
import { dismissUndoNotice, useAnnotationEdits } from "../undoableEdits";
import { isModalOpen } from "./useModalFocus";
import { createKeyboardOverlay } from "./overlays/overlayCreation";
import { requestPrint } from "../viewport/requestPrint";
import { zoomStepDown, zoomStepUp } from "../viewport/zoomCommands";
import { nudgeOverlays } from "../overlays/nudge";
import {
  arrowDelta,
  resolveCanvasKey,
  type CanvasCommand,
} from "../viewport/canvasKeymap";

/**
 * The PDF canvas's window keyboard: runs the commands canvasKeymap resolves,
 * including Space-to-pan, whose state lives in Canvas.
 */
export function useCanvasKeyboard({
  editorStore,
  scrollerRef,
  setSpacePan,
  setPanning,
  panRef,
}: {
  editorStore: PdfEditorStoreApi;
  scrollerRef: { current: HTMLElement | null };
  setSpacePan: (on: boolean) => void;
  setPanning: (on: boolean) => void;
  panRef: { current: unknown };
}): void {
  const annotations = useAnnotationEdits();
  const { t } = useTranslation();
  // True while the physical Enter press that placed an annotation (or showed
  // the unavailable hint) is still held down, so auto-repeat neither places
  // duplicates nor inserts unwanted newlines into a newly focused text box.
  const placementEnterHeldRef = useRef(false);
  const dismissPlacementHint = useRef<(() => void) | null>(null);
  useLayoutEffect(() => () => {
    dismissPlacementHint.current?.();
    dismissPlacementHint.current = null;
    placementEnterHeldRef.current = false;
    dismissUndoNotice(editorStore);
  }, [editorStore]);
  const nudgeSelected = useEditorStore((s) => s.nudgeSelected);
  const nudgeSelectedNoHistory = useEditorStore((s) => s.nudgeSelectedNoHistory);
  const beginHistoryStep = useEditorStore((s) => s.beginHistoryStep);
  const selectAllOnPage = useEditorStore((s) => s.selectAllOnPage);
  const undo = useEditorStore((s) => s.undo);
  const redo = useEditorStore((s) => s.redo);
  const setTool = useEditorStore((s) => s.setTool);
  const setAnnotDefaults = useAppStore((s) => s.setAnnotDefaults);
  const setShowShortcuts = useAppStore((s) => s.setShowShortcuts);
  const setShowFind = useAppStore((s) => s.setShowFind);
  const setShowExport = useAppStore((s) => s.setShowExport);
  const setShowSettings = useAppStore((s) => s.setShowSettings);
  const setShowGoToPage = useAppStore((s) => s.setShowGoToPage);
  const setScale = useEditorStore((s) => s.setScale);
  const setFitMode = useEditorStore((s) => s.setFitMode);
  // True while an arrow key is held for nudging, so the auto-repeat stream
  // collapses into the single history step pushed on the first keydown.
  const arrowNudgeHeldRef = useRef(false);
  const spaceHeldRef = useRef(false);
  // The control that last took focus from a pointer press rather than the
  // keyboard. Chromium focuses a button on click (macOS WebKit does not);
  // such a button leaves Space and Enter to the canvas (resolveCanvasKey).
  const pointerFocusedRef = useRef<EventTarget | null>(null);
  useEffect(() => {
    let lastInputWasPointer = false;
    const onPointerDown = () => {
      lastInputWasPointer = true;
    };
    const onKeyDown = () => {
      lastInputWasPointer = false;
    };
    const onFocusIn = (e: FocusEvent) => {
      pointerFocusedRef.current = lastInputWasPointer ? e.target : null;
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("focusin", onFocusIn, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("focusin", onFocusIn, true);
    };
  }, []);

  useEffect(() => {
    // Applies a command; false when the document's state made it a no-op,
    // so the key keeps its default.
    const run = (command: CanvasCommand): boolean => {
      const state = editorStore.getState();
      switch (command.type) {
        case "spacePan":
          spaceHeldRef.current = true;
          if (!command.repeat) setSpacePan(true);
          return true;
        case "undo":
          undo();
          return true;
        case "redo":
          redo();
          return true;
        case "copy":
          return annotations.copy();
        case "paste":
          return annotations.paste();
        case "duplicate":
          annotations.duplicate();
          return true;
        case "selectAllOnPage":
          if (isPdfTextSelectionContext()) return false;
          selectAllOnPage(state.activePageId);
          return true;
        case "goToPageDialog":
          setShowGoToPage(true);
          return true;
        case "print":
          void requestPrint(editorStore);
          return true;
        case "find":
          setShowFind(true);
          return true;
        case "zoom":
          setScale(
            command.direction === "in"
              ? zoomStepUp(state.scale)
              : zoomStepDown(state.scale),
          );
          return true;
        case "fitWidth":
          setFitMode("width");
          return true;
        case "actualSize":
          setScale(1);
          return true;
        case "nudge": {
          const { selectedIds, model } = state;
          if (selectedIds.length === 0) return false;
          // Locked overlays and contentText edits do not move. A selection
          // of only those must not record an undo step (which clears redo)
          // or swallow the arrow the page would scroll with.
          const moved = nudgeOverlays(
            model.overlays,
            selectedIds,
            model.pages,
            command.dx,
            command.dy,
          );
          if (moved.every((overlay, i) => overlay === model.overlays[i])) {
            return false;
          }
          // One history step per key HOLD, not per auto-repeat, mirroring how
          // a pointer drag is a single undo step for the whole gesture. The
          // latch is cleared on keyup below.
          if (!command.repeat && !arrowNudgeHeldRef.current) {
            arrowNudgeHeldRef.current = true;
            beginHistoryStep();
          }
          nudgeSelectedNoHistory(command.dx, command.dy);
          return true;
        }
        case "delete":
          annotations.removeSelected();
          // Delete never claimed the key.
          return false;
        case "placeArmedTool": {
          const page = state.model.pages.find((p) => p.id === state.activePageId);
          if (!page) return false;
          const { annotDefaults, activeSignature } = useAppStore.getState();
          const creation = createKeyboardOverlay({
            tool: state.tool,
            scroller: scrollerRef.current,
            page,
            scale: state.scale,
            annotDefaults,
            textDefaults: state.textDefaults,
            activeSignature,
            makeId: nanoid,
          });
          if (creation.kind === "none") return false;
          placementEnterHeldRef.current = true;
          if (creation.kind === "unavailable") {
            dismissPlacementHint.current = toast.hint(t("toast.placementUnavailable"));
            return true;
          }
          dismissPlacementHint.current?.();
          dismissPlacementHint.current = null;
          annotations.place(creation);
          return true;
        }
        case "shortcuts":
          setShowShortcuts(true);
          return true;
        case "escape":
          // Esc returns to the select tool (a dialog's own Esc closes it;
          // keys never reach here while one is open, see onKey).
          if (state.tool === "select" || state.readerMode || useAppStore.getState().showFind) return false;
          setTool("select");
          return true;
        case "tool":
          if (
            command.tool === "highlight" ||
            command.tool === "underline" ||
            command.tool === "strikethrough"
          ) {
            setAnnotDefaults({ textMarkupTool: command.tool });
          }
          setTool(command.tool);
          // Tool letters never claimed the key.
          return false;
        case "page":
          moveActivePage(editorStore, command.delta);
          return false;
      }
    };
    const onKeyDownCapture = (e: KeyboardEvent) => {
      if (e.key !== "Enter") return;
      if (!e.repeat) {
        placementEnterHeldRef.current = false;
        return;
      }
      if (placementEnterHeldRef.current && !e.isComposing && e.keyCode !== 229 && !isModalOpen()) {
        // Prevent auto-repeat from the placement press while leaving
        // propagation intact so descendant listeners stay observable.
        e.preventDefault();
      }
    };
    const onKeyUpCapture = (e: KeyboardEvent) => {
      if (e.key === "Enter") placementEnterHeldRef.current = false;
    };
    const onKey = (e: KeyboardEvent) => {
      // Dialogs own their shortcuts even with focus on the panel. Widgets
      // such as the tab strip also claim arrows before they reach the canvas.
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || isModalOpen()) return;
      if (e.altKey && e.key === "Enter") return;
      const targetFocusedByPointer = e.target === pointerFocusedRef.current &&
        !(e.target instanceof HTMLButtonElement && e.target.classList.contains("shioriReaderExit"));
      const command = resolveCanvasKey({
        key: e.key,
        code: e.code,
        metaKey: e.metaKey,
        ctrlKey: e.ctrlKey,
        shiftKey: e.shiftKey,
        repeat: e.repeat,
        target: e.target instanceof HTMLElement ? e.target : null,
        targetFocusedByPointer,
      });
      if (command && run(command)) {
        e.preventDefault();
        return;
      }
      if (spaceHeldRef.current || panRef.current) return;
      if (scrollPdfWithKey({ event: e, scroller: scrollerRef.current, targetFocusedByPointer })) {
        e.preventDefault();
      }
    };
    const releasePan = () => {
      spaceHeldRef.current = false;
      setSpacePan(false);
      setPanning(false);
      panRef.current = null;
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (arrowDelta(e.key)) arrowNudgeHeldRef.current = false;
      if (e.code === "Space") releasePan();
    };
    window.addEventListener("keydown", onKeyDownCapture, true);
    window.addEventListener("keyup", onKeyUpCapture, true);
    window.addEventListener("keydown", onKey);
    // An arrow held while the window loses focus (Cmd+Tab) sends its keyup
    // elsewhere. Left set, the latch skipped the history step of every
    // later nudge, which kept a stale redo entry that Redo swapped in.
    const onBlur = () => {
      arrowNudgeHeldRef.current = false;
      placementEnterHeldRef.current = false;
      if (spaceHeldRef.current) releasePan();
    };
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDownCapture, true);
      window.removeEventListener("keyup", onKeyUpCapture, true);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [
    editorStore,
    undo,
    redo,
    annotations,
    nudgeSelected,
    nudgeSelectedNoHistory,
    beginHistoryStep,
    selectAllOnPage,
    setTool,
    setAnnotDefaults,
    setShowShortcuts,
    setShowFind,
    setShowExport,
    setShowSettings,
    setShowGoToPage,
    setScale,
    setFitMode,
    t,
    setSpacePan,
    setPanning,
    panRef,
    scrollerRef,
  ]);
}

// The browser can scroll a focused element's ancestors, never a descendant
// like the PDF under the skip link's <main>. Fill that gap without moving
// focus or taking over native scrolling inside the page and side panels.
function scrollPdfWithKey({
  event,
  scroller,
  targetFocusedByPointer,
}: {
  event: KeyboardEvent;
  scroller: HTMLElement | null;
  targetFocusedByPointer: boolean;
}): boolean {
  if (!scroller || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return false;
  const { key, target } = event;
  const arrow = arrowDelta(key);
  if (!arrow && key !== "PageDown" && key !== "PageUp" && key !== "Home" && key !== "End") return false;
  const toolbarClick =
    targetFocusedByPointer &&
    target instanceof HTMLButtonElement &&
    !target.hasAttribute("role") &&
    target.closest("[data-shiori-toolbar-flow]");
  const readerExit = target instanceof HTMLButtonElement && target.classList.contains("shioriReaderExit");
  if (target !== document.body && target !== scroller.closest("main") && !toolbarClick && !readerExit) {
    return false;
  }

  if (arrow) {
    if (arrow.x) scroller.scrollLeft += arrow.x * 40;
    if (arrow.y) scroller.scrollTop += arrow.y * 40;
  } else if (key === "Home" || key === "End") {
    scroller.scrollTop = key === "Home" ? 0 : scroller.scrollHeight - scroller.clientHeight;
  } else {
    // Keep a little of the previous view for the eye to pick up the line.
    const step = Math.round(scroller.clientHeight * 7 / 8);
    scroller.scrollTop += key === "PageDown" ? step : -step;
  }
  return true;
}

export function isPdfTextSelectionContext(): boolean {
  const active = document.activeElement;
  if (active instanceof Element && active.closest(".shioriTextLayer")) {
    return true;
  }

  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
    return false;
  }
  for (let i = 0; i < selection.rangeCount; i += 1) {
    if (nodeClosest(selection.getRangeAt(i).commonAncestorContainer, ".shioriTextLayer")) {
      return true;
    }
  }
  return false;
}

function nodeClosest(node: Node, selector: string): Element | null {
  const element = node instanceof Element ? node : node.parentElement;
  return element?.closest(selector) ?? null;
}

function moveActivePage(editorStore: PdfEditorStoreApi, delta: -1 | 1) {
  const { model, activePageId, goToPage } = editorStore.getState();
  const current = model.pages.findIndex((p) => p.id === activePageId);
  if (current < 0) return;
  const index = Math.max(0, Math.min(model.pages.length - 1, current + delta));
  const next = model.pages[index];
  if (next && next.id !== activePageId) goToPage(next.id, index);
}
