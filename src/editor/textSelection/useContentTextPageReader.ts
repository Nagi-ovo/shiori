import { useCallback, useEffect, useMemo, useState } from "react";
import type { PdfDocument, PdfEngine } from "../../pdf/engine/types";
import type { ContentTextOverlay, PageModel } from "../../pdf/model/types";
import { CONTENT_TEXT_PREVIEW_DELAY_MS } from "../components/contentTextPreview";
import { useEditorStore } from "../store/store";
import { readEditedPageText } from "./editedPageText";

/** Changing this reader clears the DOM text layer and the user's selection.
 * While typing, clear stale words immediately but read only a settled draft. */
export function useContentTextPageReader({ doc, page }: { doc: PdfDocument; page: PageModel }) {
  const bytes = useEditorStore(s => s.opened?.bytes);
  const overlays = useEditorStore(s => s.model.overlays);
  const chains = useEditorStore(s => s.model.flowChains);
  const filtered = useMemo(() => {
    const pageEdits = overlays.filter(
      (o): o is ContentTextOverlay => o.type === "contentText" && o.pageId === page.id,
    );
    // Only the chains these edits flow through change what the page reads.
    const linked = new Set(pageEdits.flatMap(o => o.flowChainId ? [o.flowChainId] : []));
    return {
      // Match the writer's identity. An activity timestamp changes no glyphs.
      overlays: pageEdits.map(edit => ({ ...edit, localActivityAt: undefined })),
      flowChains: linked.size ? chains?.filter(chain => linked.has(chain.id)) : undefined,
    };
  }, [overlays, chains, page.id]);
  const edits = useStableByContent(filtered);
  const typing = useEditorStore(s => edits.overlays.some(edit => edit.id === s.editingOverlayId));
  const [ready, setReady] = useState(typing ? null : edits);
  if (!typing && ready !== edits) setReady(edits);

  useEffect(() => {
    if (!typing || ready === edits) return;
    const timer = window.setTimeout(() => setReady(edits), CONTENT_TEXT_PREVIEW_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [typing, ready, edits]);

  const read = useCallback(
    (options: Parameters<PdfEngine["pageText"]>[2]) =>
      readEditedPageText(doc, page, bytes, edits.overlays, edits.flowChains, options),
    [doc, page, bytes, edits],
  );
  return typing && ready !== edits ? null : read;
}

function useStableByContent<T>(value: T): T {
  const key = JSON.stringify(value);
  const [held, setHeld] = useState({ key, value });
  if (held.key === key) return held.value;
  setHeld({ key, value });
  return value;
}
