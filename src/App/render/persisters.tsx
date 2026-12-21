import { useEffect, useRef } from "react";
import { useEditorStore } from "../../editor/store/store";
import type { DocumentModel } from "../../pdf/model/types";
import type { PendingRestore } from "../../workspace/types";

export function DeferredDraftEditWatcher({
  deferredDraft,
  onEdit,
}: {
  deferredDraft: PendingRestore | null;
  onEdit: (draft: PendingRestore) => void;
}) {
  const model = useEditorStore((state) => state.model);
  // The document as it was when the draft was set aside. Only a change from
  // it is a new edit: dismissing the conflict sets the draft aside again with
  // the edit that raised it already applied, and counting that edit reopened
  // the dialog at once.
  const setAsideRef = useRef<{ draft: PendingRestore; model: DocumentModel } | null>(null);
  useEffect(() => {
    if (!deferredDraft) {
      setAsideRef.current = null;
      return;
    }
    const setAside = setAsideRef.current;
    if (setAside?.draft !== deferredDraft) {
      setAsideRef.current = { draft: deferredDraft, model };
      return;
    }
    if (model !== setAside.model) onEdit(deferredDraft);
  }, [deferredDraft, model, onEdit]);
  return null;
}
