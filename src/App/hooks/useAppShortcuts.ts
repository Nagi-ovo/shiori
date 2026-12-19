import { useEffect } from "react";
import { useTranslation } from "react-i18next";

import { isEditableKeyboardTarget } from "../../editor/components/overlays/overlayPointer";
import { useReaderModeToggle } from "../../editor/components/readerModeFocus";
import { isModalOpen } from "../../editor/components/useModalFocus";
import { toast } from "../../editor/toast";
import { useAnnotationEdits } from "../../editor/undoableEdits";
import { imageBytesToPdf } from "../../pdf/image/imagePdf";
import {
  useAppStore,
  useEditorStore,
  useEditorStoreApi,
} from "../../editor/store/store";

/**
 * Phase 1: called synchronously while the reader's action is still on the
 * stack, binding the document they were looking at. Phase 2 does the merge.
 */
type IncomingPdfAppender = () => (
  incomingBytes: Uint8Array,
  incomingName: string,
) => Promise<boolean>;

/**
 * Global keyboard and clipboard shortcuts: the
 * window-level keydown bindings (⌘/Ctrl+S → export, ⌘/Ctrl+\ → reader mode,
 * Esc → exit reader mode) and image-paste → append-as-page. Both are genuine
 * global listeners with cleanup, moved verbatim from the App God-component.
 *
 * The page appender and the text save are created once by App, so the
 * listeners install once per open document. NB: the modal ⇄ find
 * mutual-exclusion effect stays in App — it is reactive state coordination
 * over nine overlay flags, not an input listener, so it does not belong here.
 */
export function useAppShortcuts({
  beginPageMerge,
  saveActiveTextDocument,
}: {
  beginPageMerge: IncomingPdfAppender;
  /** Saves the text document on screen; false when none is. */
  saveActiveTextDocument?: () => boolean;
}): void {
  const { t } = useTranslation();
  const editorStore = useEditorStoreApi();
  const annotations = useAnnotationEdits();
  const setShowExport = useAppStore((s) => s.setShowExport);
  const setReaderMode = useEditorStore((s) => s.setReaderMode);
  const toggleReaderMode = useReaderModeToggle();
  const opened = useEditorStore((s) => s.opened);

  // Reader-mode global hotkeys: Cmd/Ctrl + \ toggles, Esc exits when
  // active. Listens at the window level so the binding works whether
  // the keyboard focus is on the canvas, a thumbnail, or a toolbar
  // button. Form controls and editable content still get to handle
  // the key first (Esc inside the find panel, for example) — the
  // editable check is the same one the rest of the editor uses.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      // ⌘S is checked BEFORE the editable guard, unlike every other binding
      // here: saving while the caret sits in the Markdown editor is the single
      // most common way to press it, and an editor that ignores ⌘S mid-typing
      // is broken. Everything below still defers to the focused field.
      if (mod && (e.key === "s" || e.key === "S")) {
        // Text documents save back over the file they were opened from. PDFs
        // have no separate save step (edits autosave to the draft), so there
        // "save" means export — map the reflex to the export dialog.
        if (saveActiveTextDocument?.()) {
          e.preventDefault();
          return;
        }
        if (editorStore.getState().opened) {
          e.preventDefault();
          setShowExport(true);
        }
        return;
      }
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      if (isEditableKeyboardTarget(e.target) || isModalOpen()) return;
      if (mod && !e.altKey && !e.shiftKey && e.key === "\\") {
        e.preventDefault();
        if (!e.repeat && editorStore.getState().editingOverlayId === null) toggleReaderMode();
        return;
      }
      if (e.key === "Escape" && editorStore.getState().readerMode) {
        if (
          editorStore.getState().editingOverlayId !== null ||
          useAppStore.getState().showFind
        ) {
          return;
        }
        e.preventDefault();
        setReaderMode(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    saveActiveTextDocument,
    editorStore,
    setReaderMode,
    setShowExport,
    toggleReaderMode,
  ]);

  // macOS predefined Paste owns ⌘V before WKWebView can emit keydown, but it
  // still dispatches a DOM paste event. Handle the in-app annotation clipboard
  // here first, while leaving editable targets to native text paste and using
  // the same event for image-paste-as-page when no annotations are pending.
  useEffect(() => {
    if (!opened) return;
    const onPaste = (e: ClipboardEvent) => {
      if (e.defaultPrevented || isEditableKeyboardTarget(e.target) || isModalOpen()) return;
      if (annotations.paste()) {
        e.preventDefault();
        return;
      }
      const item = Array.from(e.clipboardData?.items ?? []).find((entry) =>
        entry.type === "image/png" ||
        entry.type === "image/jpeg" ||
        entry.type === "image/jpg"
      );
      if (!item) return;
      const file = item.getAsFile();
      if (!file) return;
      e.preventDefault();
      // Bind the target document NOW, before decoding the image and before
      // the merge queue drains. Both take long enough for the reader to
      // switch tabs, and resolving the target afterwards dropped the page
      // into whichever document they had moved to — reporting success.
      const appendToRequestedDocument = beginPageMerge();
      void (async () => {
        const imageBytes = new Uint8Array(await file.arrayBuffer());
        const pdfBytes = await imageBytesToPdf(imageBytes, file.type);
        const ok = await appendToRequestedDocument(
          pdfBytes,
          file.name || "pasted-image.pdf",
        );
        if (ok) toast.show(t("toast.imagePageAdded"));
      })().catch((err) => {
        toast.error(t("error.unknown.title"), (err as Error).message);
      });
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [annotations, beginPageMerge, opened, t]);
}
