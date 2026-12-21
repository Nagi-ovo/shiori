import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { Overlay } from "../pdf/model/types";
import {
  activePdfEditorStore,
  useAppStore,
  useEditorStore,
  useEditorStoreApi,
  type PdfEditorStoreApi,
} from "./store/store";
import { toast } from "./toast";

// An Undo button promises to reverse the edit it names. There can be only
// one such edit at the top of the active document's history.
let current: { editor: PdfEditorStoreApi; dismiss: () => void } | null = null;

export function dismissUndoNotice(owner?: PdfEditorStoreApi) {
  if (!owner || current?.editor === owner) current?.dismiss();
}

function withUndo({
  editor,
  label,
  apply,
}: {
  editor: PdfEditorStoreApi;
  label: string;
  apply: () => string;
}) {
  const before = editor.getState();
  const message = apply();
  const { model, undoStack, opened, readerMode } = editor.getState();
  if (before.model === model || before.undoStack === undoStack || !undoStack.length) return;

  function stillCurrent() {
    const state = editor.getState();
    return (
      activePdfEditorStore() === editor &&
      state.opened?.doc === opened?.doc &&
      state.readerMode === readerMode &&
      state.model === model &&
      state.undoStack === undoStack
    );
  }

  if (!stillCurrent()) return;
  dismissUndoNotice();
  const unsubscribe = editor.subscribe(() => {
    if (!stillCurrent()) dismissUndoNotice(editor);
  });
  const dismiss = toast.showAction({
    message,
    action: {
      label,
      onClick() {
        // A click may already be queued when the viewer changes or the card
        // expires. The same model can even return after an Undo and Redo.
        if (current?.dismiss !== dismiss) return;
        dismiss();
        if (stillCurrent()) editor.getState().undo();
      },
    },
    onDismiss() {
      unsubscribe();
      current = null;
    },
  });
  current = { editor, dismiss };
}

/** Commands shared by canvas shortcuts and the webview's native paste event. */
export function useAnnotationEdits() {
  const editor = useEditorStoreApi();
  const { t } = useTranslation();
  return useMemo(() => {
    const edit = (apply: () => string) => withUndo({ editor, label: t("toast.undo"), apply });
    return {
      place({ overlay, edit: startEditing }: { overlay: Overlay; edit: boolean }) {
        edit(() => {
          const state = editor.getState();
          state.addOverlay(overlay);
          // Select on arrival so arrows position the new mark immediately.
          state.selectOnly(overlay.id);
          if (startEditing) state.setEditingOverlayId(overlay.id);
          return t("toast.placedAnnotation");
        });
      },
      copy() {
        const state = editor.getState();
        if (!state.selectedIds.length) return false;
        state.copySelected();
        const count = useAppStore.getState().overlayClipboard.length;
        if (count) toast.show(t("toast.copiedAnnotations", { count }));
        return true;
      },
      paste() {
        const { activePageId, model, pasteClipboard } = editor.getState();
        const count = useAppStore.getState().overlayClipboard.length;
        if (!count || !activePageId) return false;
        edit(() => {
          pasteClipboard(activePageId);
          const page = model.pages.findIndex((p) => p.id === activePageId) + 1;
          return t("toast.pastedAnnotations", { count, page });
        });
        return true;
      },
      duplicate() {
        edit(() => {
          const { model, duplicateSelected } = editor.getState();
          duplicateSelected();
          const count = editor.getState().model.overlays.length - model.overlays.length;
          return t("toast.duplicatedAnnotations", { count });
        });
      },
      removeSelected() {
        edit(() => {
          const { model, removeSelected } = editor.getState();
          removeSelected();
          const count = model.overlays.length - editor.getState().model.overlays.length;
          return t("toast.removedAnnotations", { count });
        });
      },
    };
  }, [editor, t]);
}

/** Both the thumbnail and its menu offer removal only when another page remains. */
export function usePageRemoval() {
  const editor = useEditorStoreApi();
  const { t } = useTranslation();
  const available = useEditorStore((state) => state.model.pages.length > 1);
  if (!available) return undefined;
  return (id: string) => {
    const { model, deletePage } = editor.getState();
    const index = model.pages.findIndex((p) => p.id === id);
    if (index < 0) return;
    withUndo({
      editor,
      label: t("toast.undo"),
      apply() {
        deletePage(id);
        return t("toast.deletedPage", { page: index + 1 });
      },
    });
  };
}
