import { useAppStore, useEditorStoreApi } from "../store/store";
import { isEditableKeyboardTarget } from "./overlays/overlayPointer";
import { useEscapeClose } from "./useEscapeClose";
import { isModalOpen } from "./useModalFocus";

export function useMobilePagesDrawerDismiss(active: boolean) {
  const editor = useEditorStoreApi();
  const dismiss = () => {
    editor.getState().setShowThumbs(false);
    window.queueMicrotask(() => {
      if (isModalOpen()) return;
      // A touch can leave focus on an unrelated element. The launcher may
      // also have moved into More while the drawer was open.
      document.querySelector<HTMLButtonElement>(
        '[data-shiori-toolbar] button:is([data-tool="thumbs"], [data-tool="more"]):not(:disabled)',
      )?.focus({ preventScroll: true });
    });
  };
  useEscapeClose(active, dismiss, {
    shouldHandle: (event) =>
      !isModalOpen() &&
      !isEditableKeyboardTarget(event.target) &&
      editor.getState().editingOverlayId === null &&
      !useAppStore.getState().showFind,
  });
  return dismiss;
}
