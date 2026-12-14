import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { useTranslation } from "react-i18next";
import type { ContentTextOverlay, PageModel } from "../../pdf/model/types";
import { isBlankPage } from "../../pdf/model/types";
import { readEditedPageText } from "../textSelection/editedPageText";
import type { PdfDocument } from "../../pdf/engine/types";
import { T } from "../../design/tokens";
import { Ic } from "./icons";
import { IconBtn } from "./ui";
import { SearchTextLimitError } from "../search/findMatches";
import {
  findLayoutSearchMatches,
  indexLayoutSearchPages,
  type LayoutSearchPageText,
} from "../search/layoutSearch";
import { pageJumpForOffscreenSearchMatch } from "../search/navigation";
import { isEditableKeyboardTarget } from "./overlays/overlayPointer";
import { useEditorStore } from "../store/store";
import {
  buildSemanticTextLayerModel,
  semanticUnitsToSearchIndex,
} from "../textSelection/semanticText";

type Props = {
  doc: PdfDocument;
  pages: PageModel[];
  open: boolean;
  onClose: () => void;
};

type IndexStatus = "idle" | "loading" | "ready" | "error";

const MAX_FIND_INDEXED_TEXT_CHARACTERS = 10_000_000;

export function FindPanel({ doc, pages, open, onClose }: Props) {
  const { t } = useTranslation();
  const sourceBytes = useEditorStore((s) => s.opened?.bytes);
  // Adding markup replaces the overlay array but leaves text edits alone.
  const contentEdits = useEditorStore(useShallow((s) => open
    ? s.model.overlays.filter((o): o is ContentTextOverlay => o.type === "contentText")
    : [],
  ));
  const flowChains = useEditorStore((s) => open ? s.model.flowChains : undefined);
  // Undo can copy every edit even when only markup changed. Restart on the
  // contents of the revision, and snapshot its inputs once for the whole read.
  const textRevision = useMemo(
    () => JSON.stringify([contentEdits, flowChains]),
    [contentEdits, flowChains],
  );
  const readEdits = useEffectEvent(() => ({ contentEdits, flowChains }));
  const inputRef = useRef<HTMLInputElement | null>(null);
  const goToPage = useEditorStore((s) => s.goToPage);
  const setSearchMatchHighlight = useEditorStore((s) => s.setSearchMatchHighlight);
  const revealSearchMatch = useEditorStore((s) => s.revealSearchMatch);
  const cancelSearchReveal = useEditorStore((s) => s.cancelSearchReveal);
  const [query, setQuery] = useState("");
  const [indexedPages, setIndexedPages] = useState<LayoutSearchPageText[]>([]);
  const [loadedCount, setLoadedCount] = useState(0);
  const [status, setStatus] = useState<IndexStatus>("idle");
  // A repeated step is a new request even when there's just one result.
  const [cursor, setCursor] = useState({ index: 0 });
  const revealRequested = useRef(false);

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      const el = inputRef.current;
      el?.focus();
      // The query survives close/reopen; select it so typing replaces the
      // old search while Enter still steps through the kept matches.
      el?.select();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    // A wheel or drag can happen while indexing, or between a jump to a
    // virtual page and the arrival of its text. Give the reader priority.
    const cancel = () => {
      revealRequested.current = false;
      cancelSearchReveal();
    };
    const onInput = (event: Event) => {
      if (event.target instanceof window.Element && event.target.closest("[data-shiori-pdf-scroller]")) {
        cancel();
      }
    };
    // Scrollbars, keys and assistive tools can scroll without a wheel.
    // Once a jump starts its own scroll events must not cancel refinement.
    const onScroll = (event: Event) => {
      if (revealRequested.current) onInput(event);
    };
    window.addEventListener("wheel", onInput, { capture: true, passive: true });
    window.addEventListener("pointerdown", onInput, true);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("wheel", onInput, true);
      window.removeEventListener("pointerdown", onInput, true);
      window.removeEventListener("scroll", onScroll, true);
      cancel();
    };
  }, [open, doc, cancelSearchReveal]);

  // Keep a completed index across close/reopen. History shares the pages
  // array, so text edits also need their own revision.
  const indexedForRef = useRef<{
    doc: PdfDocument;
    pages: PageModel[];
    sourceBytes: Uint8Array | undefined;
    textRevision: string;
  } | null>(null);

  useEffect(() => {
    // The panel can stay mounted across document changes. Do not retain
    // the previous file's bytes while Find is closed.
    if (indexedForRef.current?.sourceBytes !== sourceBytes) indexedForRef.current = null;
    if (!open) return;
    if (
      indexedForRef.current?.doc === doc &&
      indexedForRef.current.pages === pages &&
      indexedForRef.current.textRevision === textRevision
    ) {
      return;
    }
    const { contentEdits, flowChains } = readEdits();
    let cancelled = false;

    (async () => {
      await Promise.resolve();
      if (cancelled) return;
      // Clearing the results invalidates their key too. Otherwise undo during
      // a pending read can hit the old revision and leave Find loading forever.
      indexedForRef.current = null;
      setStatus("loading");
      setLoadedCount(0);
      setIndexedPages([]);

      const editsByPage = new Map<string, ContentTextOverlay[]>();
      for (const edit of contentEdits) {
        const edits = editsByPage.get(edit.pageId) ?? [];
        edits.push(edit);
        editsByPage.set(edit.pageId, edits);
      }
      const next: LayoutSearchPageText[] = [];
      let indexedCharacters = 0;
      for (let i = 0; i < pages.length; i += 1) {
        const page = pages[i];
        if (!page) continue;
        if (isBlankPage(page)) {
          next.push({
            pageId: page.id,
            pageNumber: i + 1,
            text: "",
          });
          setLoadedCount(i + 1);
          continue;
        }
        const edits = editsByPage.get(page.id) ?? [];
        const { content } = await readEditedPageText(doc, page, sourceBytes, edits, flowChains, {
          textOnly: true,
          checkAbort: () => {
            if (cancelled) throw new Error("Find indexing was cancelled");
          },
        });
        if (cancelled) return;
        // The same text and breaks CLI search and quote anchors match.
        const { text, layoutBreaks, hardBreaks } = semanticUnitsToSearchIndex(
          buildSemanticTextLayerModel(content).units,
        );
        indexedCharacters += text.length;
        if (indexedCharacters > MAX_FIND_INDEXED_TEXT_CHARACTERS) {
          throw new SearchTextLimitError(
            `Document search text exceeds ${MAX_FIND_INDEXED_TEXT_CHARACTERS} characters`,
          );
        }
        next.push({
          pageId: page.id,
          pageNumber: i + 1,
          text,
          layoutBreaks,
          hardBreaks,
        });
        setLoadedCount(i + 1);
      }
      setIndexedPages(next);
      setStatus("ready");
      indexedForRef.current = { doc, pages, sourceBytes, textRevision };
    })().catch((err) => {
      if (cancelled) return;
      console.error("find index failed", err);
      setStatus("error");
    });

    return () => {
      cancelled = true;
    };
  }, [doc, open, pages, sourceBytes, textRevision]);

  const searchIndexResult = useMemo(() => {
    try {
      return { pages: indexLayoutSearchPages(indexedPages), failed: false };
    } catch (error) {
      if (error instanceof SearchTextLimitError) {
        console.error("find search index exceeded safety limits", error);
        return { pages: [], failed: true };
      }
      throw error;
    }
  }, [indexedPages]);
  const matchResult = useMemo(() => {
    if (searchIndexResult.failed) {
      return { matches: [], truncated: false, failed: true };
    }
    try {
      return {
        ...findLayoutSearchMatches(searchIndexResult.pages, query),
        failed: false,
      };
    } catch (error) {
      if (error instanceof SearchTextLimitError) {
        console.error("find query exceeded safety limits", error);
        return { matches: [], truncated: false, failed: true };
      }
      throw error;
    }
  }, [query, searchIndexResult]);
  const matches = matchResult.matches;
  const effectiveStatus: IndexStatus = matchResult.failed ? "error" : status;
  const activeMatchIndex =
    query.trim() && matches.length > 0
      ? Math.min(cursor.index, matches.length - 1)
      : -1;

  useEffect(() => {
    const index = indexedForRef.current;
    if (
      !open || effectiveStatus !== "ready" || index?.doc !== doc ||
      index.pages !== pages || index.sourceBytes !== sourceBytes || index.textRevision !== textRevision
    ) {
      setSearchMatchHighlight(null);
      return;
    }
    const reveal = revealRequested.current;
    revealRequested.current = false;
    const match = matches[activeMatchIndex];
    if (!match) {
      setSearchMatchHighlight(null);
      return;
    }
    const highlight = {
      pageId: match.pageId,
      charStart: match.index,
      charEnd: match.end,
    };
    if (!reveal) {
      setSearchMatchHighlight(highlight);
      return;
    }
    const jump = pageJumpForOffscreenSearchMatch(match, pages);
    if (jump) goToPage(jump.pageId, jump.index);
    revealSearchMatch(highlight);
  }, [
    activeMatchIndex,
    cursor,
    doc,
    effectiveStatus,
    goToPage,
    matches,
    open,
    pages,
    revealSearchMatch,
    setSearchMatchHighlight,
    sourceBytes,
    textRevision,
  ]);

  useEffect(
    () => () => {
      setSearchMatchHighlight(null);
    },
    [setSearchMatchHighlight],
  );

  const go = useCallback(
    (delta: -1 | 1) => {
      if (matches.length === 0) return;
      revealRequested.current = true;
      setCursor((current) => {
        const base = Math.min(current.index, matches.length - 1);
        return { index: (base + delta + matches.length) % matches.length };
      });
    },
    [matches.length],
  );

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (e.key === "Escape") {
        // A dialog stacked above the panel owns Escape; the Modal shell marks
        // itself with this attribute and runs its own handler.
        if (document.querySelector("[data-shiori-modal-open]")) return;
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      // Arrow keys belong to whatever is being typed in. Without this guard,
      // editing a text annotation while the find panel was open meant Up/Down
      // moved the search selection and scrolled the page away instead of
      // moving the caret. The find field itself is exempt — stepping through
      // matches with the arrows is the point of it.
      const inField = e.target === inputRef.current;
      if (!inField && isEditableKeyboardTarget(e.target)) return;

      if (mod && (e.key === "g" || e.key === "G")) {
        e.preventDefault();
        // Canvas binds Cmd/Ctrl+G to Go To Page. Both listeners fired, so
        // pressing it while searching jumped matches AND opened the dialog,
        // closing the find panel and losing the position.
        e.stopPropagation();
        go(e.shiftKey ? -1 : 1);
        return;
      }
      if (e.key === "F3") {
        e.preventDefault();
        e.stopPropagation();
        go(e.shiftKey ? -1 : 1);
        return;
      }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        go(e.key === "ArrowUp" ? -1 : 1);
      }
    };
    // CAPTURE phase, deliberately. Canvas binds its own window keydown in the
    // bubble phase and registered first, so neither preventDefault nor
    // stopImmediatePropagation from a bubble-phase listener here could stop it
    // — both listeners simply ran. Capturing on window happens before any
    // bubble-phase listener on window, so stopPropagation here really does
    // keep the event from reaching it.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, onClose, go]);

  if (!open) return null;

  const activeMatch = activeMatchIndex >= 0 ? matches[activeMatchIndex] : null;
  const statusText = buildStatusText(
    t,
    effectiveStatus,
    query,
    loadedCount,
    pages.length,
    matchResult.truncated ? `${matches.length}+` : matches.length,
    activeMatchIndex,
  );
  const counterText = activeMatch
    ? t("find.count", {
        current: activeMatchIndex + 1,
        total: matchResult.truncated ? `${matches.length}+` : matches.length,
      })
    : null;

  return (
    <div
      className="shioriPrintHide"
      style={{
        position: "fixed",
        top: "calc(58px + var(--shiori-safe-top, 0px))",
        right: "calc(18px + var(--shiori-safe-right, 0px))",
        width:
          "min(420px, calc(100vw - 36px - var(--shiori-safe-left, 0px) - var(--shiori-safe-right, 0px)))",
        zIndex: 35,
        background: T.cream,
        border: `1px solid ${T.rule}`,
        borderRadius: 4,
        boxShadow:
          "0 18px 48px rgba(20,16,10,0.18), 0 1px 3px rgba(20,16,10,0.08)",
        overflow: "hidden",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          padding: 10,
          borderBottom: `1px solid ${T.ruleSoft}`,
        }}
      >
        <Ic.search />
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => {
            const value = e.currentTarget.value;
            revealRequested.current = value.trim().length > 0;
            setQuery(value);
            setCursor({ index: 0 });
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") onClose();
            if (e.key === "Enter") {
              e.preventDefault();
              go(e.shiftKey ? -1 : 1);
            }
          }}
          placeholder={t("find.placeholder")}
          style={{
            flex: 1,
            minWidth: 0,
            height: 30,
            border: `1px solid ${T.rule}`,
            borderRadius: 4,
            background: T.surface,
            color: T.ink,
            padding: "0 9px",
            outline: "none",
            font: `13px/1 ${T.sans}`,
          }}
        />
        {counterText ? (
          <span
            style={{
              font: `500 11px/1 ${T.mono}`,
              color: T.dim,
              whiteSpace: "nowrap",
            }}
          >
            {counterText}
          </span>
        ) : null}
        <IconBtn
          title={t("find.previous")}
          onClick={() => go(-1)}
          disabled={matches.length === 0}
        >
          <Ic.chev style={{ transform: "rotate(-90deg)" }} />
        </IconBtn>
        <IconBtn
          title={t("find.next")}
          onClick={() => go(1)}
          disabled={matches.length === 0}
        >
          <Ic.chev style={{ transform: "rotate(90deg)" }} />
        </IconBtn>
        <IconBtn title={t("find.close")} onClick={onClose}>
          <Ic.x />
        </IconBtn>
      </div>
      <div style={{ padding: "9px 12px 11px" }}>
        {activeMatch ? (
          <div
            style={{
              display: "flex",
              alignItems: "flex-start",
              gap: 8,
              color: T.ink2,
              font: `12.5px/1.45 ${T.sans}`,
            }}
          >
            <span
              style={{
                flex: "0 0 auto",
                border: `1px solid ${T.ruleSoft}`,
                borderRadius: 999,
                color: T.dim,
                background: T.surface,
                padding: "2px 6px",
                font: `500 10.5px/1.2 ${T.mono}`,
                whiteSpace: "nowrap",
              }}
            >
              {t("find.pageShort", { page: activeMatch.pageNumber })}
            </span>
            <span
              style={{
                minWidth: 0,
                overflowWrap: "break-word",
              }}
            >
              {activeMatch.snippet.before}
              <span style={{ color: T.accentText, fontWeight: 700 }}>
                {activeMatch.snippet.match}
              </span>
              {activeMatch.snippet.after}
            </span>
          </div>
        ) : (
          <div
            style={{
              font: `500 11px/1 ${T.mono}`,
              letterSpacing: ".04em",
              textTransform: "uppercase",
              color: effectiveStatus === "error" ? T.rect : T.dim,
            }}
          >
            {statusText}
          </div>
        )}
      </div>
    </div>
  );
}

function buildStatusText(
  t: (key: string, vars?: Record<string, unknown>) => string,
  status: IndexStatus,
  query: string,
  loaded: number,
  totalPages: number,
  totalMatches: number | string,
  activeIndex: number,
): string {
  if (status === "loading") {
    return t("find.loading", { loaded, total: totalPages });
  }
  if (status === "error") return t("find.error");
  if (!query.trim()) return t("find.empty");
  if (totalMatches === 0) return t("find.noMatches");
  return t("find.count", {
    current: activeIndex + 1,
    total: totalMatches,
  });
}
