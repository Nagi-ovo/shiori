import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { T } from "../../design/tokens";
import { formatBytes, formatRelative, relativeLabelsFor } from "../../shared/format";
import { useNow } from "../hooks/useNow";
import type { useRecentDocuments } from "../hooks/useRecentDocuments";
import type { RecentEntry } from "../recentDocs";
import { Ic } from "./icons";
import { MiniIconBtn, Modal } from "./ui";
import "./RecentDocuments.css";

type Documents = ReturnType<typeof useRecentDocuments>;
type TooltipPoint = { x: number; y: number };

export function RecentDocuments({
  documents: { rows: recent, review, showPickerHint },
  focusOpenFile,
}: {
  documents: Documents;
  focusOpenFile: () => void;
}) {
  const { t, i18n } = useTranslation();
  const now = useNow(60_000);
  const relativeLabels = relativeLabelsFor(i18n.resolvedLanguage ?? i18n.language);
  const list = useRef<HTMLDivElement>(null);
  const focusIndex = useRef<number | null>(null);

  function removeAt({ index, remove }: {
    index: number;
    remove: Documents["rows"][number]["remove"];
  }) {
    if (remove() !== "unchanged") focusIndex.current = index;
  }

  // The trigger disappears on removal. After modal cleanup, focus the next
  // document (or the last one), never the next destructive action.
  useEffect(() => {
    const index = focusIndex.current;
    if (index === null) return;
    focusIndex.current = null;
    const buttons = list.current?.querySelectorAll<HTMLButtonElement>("[data-recent-open]");
    const next = buttons?.[Math.min(index, buttons.length - 1)];
    if (next) next.focus();
    else focusOpenFile();
  }, [recent, focusOpenFile]);

  return (
    <>
      <div data-landing-recent-list ref={list}>
        <h2
          id="landing-recent-heading"
          style={{
            font: `500 11px/1 ${T.mono}`,
            color: T.dim,
            letterSpacing: ".08em",
            textTransform: "uppercase",
            margin: "0 0 20px",
          }}
        >
          {t("landing.recentHeader")}
        </h2>
        {recent.length === 0 ? (
          <div
            style={{
              font: `15px/1.55 ${T.sans}`,
              color: T.dim,
              padding: "18px 0",
              borderTop: `1px solid ${T.rule}`,
              borderBottom: `1px solid ${T.rule}`,
            }}
          >
            {t(
              showPickerHint
                ? "landing.recentUnsupported"
                : "landing.recentEmpty",
            )}
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column" }}>
            {recent.map((row, i) => (
              <RecentRow
                key={row.key}
                entry={row.entry}
                first={i === 0}
                now={now}
                labels={relativeLabels}
                needsAccess={row.needsAccess}
                onClick={row.open}
                onForget={() => removeAt({ index: i, remove: row.remove })}
              />
            ))}
          </div>
        )}
      </div>
      {review ? (
        <RemoveDialog
          review={review}
          onConfirm={() => removeAt({
            index: recent.findIndex((row) => row.key === review.key),
            remove: review.confirm,
          })}
        />
      ) : null}
    </>
  );
}

function RemoveDialog({
  review: { entry, namesake, use, open, cancel },
  onConfirm,
}: {
  review: NonNullable<Documents["review"]>;
  onConfirm: () => void;
}) {
  const { t, i18n } = useTranslation();
  const label = useId();
  const cancelButton = useRef<HTMLButtonElement>(null);
  const filename = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const cancel = cancelButton.current;
    const panel = cancel?.closest('[role="dialog"]');
    if (!cancel || !panel) return;
    // Focusing a button below the fold would scroll past the warning.
    const fits = cancel.getBoundingClientRect().bottom <= panel.getBoundingClientRect().bottom;
    (fits ? cancel : filename.current)?.focus({ preventScroll: true });
    function revealAction() {
      const focused = document.activeElement;
      if (focused instanceof HTMLButtonElement && panel?.contains(focused)) {
        focused.scrollIntoView({ block: "nearest" });
      }
    }
    window.addEventListener("resize", revealAction);
    return () => window.removeEventListener("resize", revealAction);
  }, [use]);
  const closed = use === "unused";
  const merged = entry.localPdf === "merged";
  const title = !closed
    ? t("landing.remove.inUse")
    : merged ? t("landing.remove.mergedTitle") : t("landing.remove.title");
  const date = new Date(entry.savedAt);
  const lastVisit = namesake && entry.savedAt > 0 && Number.isFinite(date.valueOf())
    ? date.toLocaleString(i18n.resolvedLanguage, { dateStyle: "medium", timeStyle: "medium" })
    : null;
  const explanation = use === "here"
    ? t("landing.remove.here")
    : use === "elsewhere"
      ? t("landing.remove.elsewhere")
      : merged
        ? t("landing.remove.merged")
        : t("landing.remove.text");
  return (
    <Modal
      title={title}
      width={542}
      onClose={cancel}
      hideClose
    >
      <div id={label} className="shioriRecentReview">
        <bdi ref={filename} tabIndex={-1}>{entry.name}</bdi>
        {entry.path && entry.path !== entry.name ? <bdi dir="ltr">{entry.path}</bdi> : null}
        {namesake ? (
          <small>{lastVisit && `${lastVisit} · `}{formatBytes(entry.size)}</small>
        ) : null}
        <p>
          {explanation}
          {closed && (entry.path || entry.webFileHandleId)
            ? " " + t("landing.remove.original")
            : null}
        </p>
      </div>
      <div className="shioriRecentActions">
        <button ref={cancelButton} type="button" aria-describedby={label} onClick={cancel}>
          {t("landing.remove.cancel")}
        </button>
        {use !== "elsewhere" ? (
          <button type="button" className="open" onClick={open}>
            {use === "here" ? t("landing.remove.back") : t("landing.remove.open")}
          </button>
        ) : null}
        {closed ? (
          <button type="button" className="discard" onClick={onConfirm}>
            {t("landing.remove.confirm")}
          </button>
        ) : null}
      </div>
    </Modal>
  );
}

// Recent-document thumbnail. 60×78 mini page with a title bar, a
// few content lines, one highlight band. Just enough signal to read
// as a preview; not a real PDF render. Once real thumbnail capture
// lands (offscreen render → IndexedDB), this becomes the
// fallback for documents without a captured thumbnail.
function RecentThumb() {
  return (
    <div
      style={{
        width: 76,
        height: 98,
        background: `linear-gradient(180deg, ${T.surface} 0%, ${T.cream} 100%)`,
        border: `1px solid ${T.ruleSoft}`,
        borderRadius: 4,
        padding: "8px 9px",
        display: "flex",
        flexDirection: "column",
        gap: 2.5,
        overflow: "hidden",
        flex: "0 0 auto",
        boxShadow: "0 1px 2px rgba(10,14,24,0.04)",
      }}
    >
      <div
        style={{
          height: 3.5,
          width: "65%",
          background: T.ink2,
          borderRadius: 1,
          marginBottom: 4,
        }}
      />
      {[92, 80, 86, 72].map((w, i) => (
        <div
          key={`a${i}`}
          style={{
            height: 1.6,
            width: `${w}%`,
            background: T.soft,
            borderRadius: 1,
          }}
        />
      ))}
      <div
        style={{
          height: 3.5,
          width: "55%",
          background: T.highlightSoft,
          borderRadius: 1,
        }}
      />
      {[68, 76, 60].map((w, i) => (
        <div
          key={`b${i}`}
          style={{
            height: 1.6,
            width: `${w}%`,
            background: T.soft,
            borderRadius: 1,
          }}
        />
      ))}
    </div>
  );
}

// Recents thumbnail stand-in for text documents, which have no page render.
// HTML renders its stored markup in a scaled, sandboxed, remote-blocked
// iframe so the thumbnail looks like the rendered page; Markdown shows a tiny
// Finder-style text excerpt. Both carry a small kind tag, and fall back to
// just the tag when nothing was stored (older entries).
function KindThumb({
  kind,
  preview,
  htmlPreview,
}: {
  kind: "markdown" | "html";
  preview?: string;
  htmlPreview?: string;
}) {
  return (
    <div
      style={{
        width: 76,
        height: 98,
        background:
          kind === "html" && htmlPreview
            ? "#fff"
            : `linear-gradient(180deg, ${T.surface} 0%, ${T.cream} 100%)`,
        border: `1px solid ${T.ruleSoft}`,
        borderRadius: 4,
        flex: "0 0 auto",
        boxShadow: "0 1px 2px rgba(10,14,24,0.04)",
        position: "relative",
        overflow: "hidden",
      }}
    >
      {kind === "html" && htmlPreview ? (
        <iframe
          aria-hidden
          title=""
          tabIndex={-1}
          scrolling="no"
          // sandbox="" = no scripts, no same-origin; the embedded CSP blocks
          // every remote load so the preview is static and private.
          sandbox=""
          srcDoc={`<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; media-src data:; style-src 'unsafe-inline' data:; font-src data:;"><base target="_blank">${htmlPreview}`}
          style={{
            width: 600,
            height: 774,
            border: 0,
            transform: "scale(0.1267)",
            transformOrigin: "top left",
            pointerEvents: "none",
            background: "#fff",
          }}
        />
      ) : preview ? (
        <div
          aria-hidden
          style={{
            position: "absolute",
            inset: 0,
            padding: "7px 7px 14px",
            font: `5px/1.65 ${T.mono}`,
            color: T.ink2,
            whiteSpace: "pre-wrap",
            wordBreak: "break-word",
            overflow: "hidden",
          }}
        >
          {preview}
        </div>
      ) : null}
      <span
        style={{
          position: "absolute",
          bottom: 4,
          right: 4,
          font: `700 7px/1 ${T.mono}`,
          color: T.dim,
          background: T.surface,
          border: `1px solid ${T.ruleSoft}`,
          borderRadius: 2,
          padding: "1px 3px",
          letterSpacing: ".06em",
        }}
      >
        {kind === "markdown" ? "MD" : "HTML"}
      </span>
    </div>
  );
}

// PDFs only — the extension is redundant and makes long names fight
// for column width. Strip a trailing `.pdf` (case-insensitive) before
// rendering; RecentRow provides a full-name hover tooltip for disambiguation.
function FilenameLine({ name }: { name: string }) {
  const display = name.replace(/\.pdf$/i, "");
  return (
    <div
      style={{
        font: `500 15.5px/1.3 ${T.sans}`,
        color: T.ink,
        letterSpacing: "-.005em",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
      }}
    >
      {display}
    </div>
  );
}

function RecentRow({
  entry,
  first,
  now,
  labels,
  needsAccess,
  onClick,
  onForget,
}: {
  entry: RecentEntry;
  first: boolean;
  now: number;
  labels: import("../../shared/format").RelativeLabels;
  needsAccess: boolean;
  onClick: () => void;
  onForget: () => void;
}) {
  const { t } = useTranslation();
  const stateId = useId();
  const [hover, setHover] = useState(false);
  const [tooltipAt, setTooltipAt] = useState<TooltipPoint | null>(null);
  const tooltipPosition = tooltipAt ? placeTooltip(tooltipAt) : null;
  // Rules live on the outer shell, the hover wash lives on an inset
  // inner block with rounded corners. Without the split, hover draws a
  // rectangle edge-to-edge with the rules and reads as a hard chopped
  // slab instead of a soft highlight.
  return (
    <div
      style={{
        borderTop: first ? `1px solid ${T.rule}` : "none",
        borderBottom: `1px solid ${T.rule}`,
        padding: "4px 0",
      }}
    >
      <div
        onMouseEnter={(e) => {
          setHover(true);
          setTooltipAt({ x: e.clientX, y: e.clientY });
        }}
        onMouseMove={(e) => setTooltipAt({ x: e.clientX, y: e.clientY })}
        onMouseLeave={() => {
          setHover(false);
          setTooltipAt(null);
        }}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 14,
          padding: "8px 10px",
          margin: "0 -10px",
          borderRadius: 8,
          cursor: "pointer",
          background: hover ? T.hoverTint : "transparent",
          transition: "background .12s",
        }}
      >
        <button
          type="button"
          onClick={onClick}
          aria-label={entry.name}
          aria-describedby={entry.textDirty ? stateId : undefined}
          data-recent-open
          style={{
            appearance: "none",
            border: "none",
            padding: 0,
            margin: 0,
            background: "transparent",
            color: "inherit",
            cursor: "pointer",
            display: "flex",
            alignItems: "center",
            gap: 14,
            flex: 1,
            minWidth: 0,
            textAlign: "left",
          }}
        >
          {tooltipPosition ? (
            <div
              style={{
                position: "fixed",
                left: tooltipPosition.left,
                top: tooltipPosition.top,
                maxWidth: tooltipPosition.maxWidth,
                zIndex: 100,
                padding: "7px 9px",
                borderRadius: 4,
                background: T.ink,
                color: T.paper,
                boxShadow: "0 10px 24px rgba(20,16,10,0.18)",
                font: `500 12.5px/1.35 ${T.sans}`,
                overflowWrap: "anywhere",
                pointerEvents: "none",
                boxSizing: "border-box",
              }}
            >
              {entry.name}
            </div>
          ) : null}
          {entry.thumb ? (
            <img
              src={entry.thumb}
              alt=""
              loading="lazy"
              draggable={false}
              style={{
                width: 76,
                height: 98,
                objectFit: "cover",
                objectPosition: "top",
                border: `1px solid ${T.ruleSoft}`,
                borderRadius: 4,
                background: T.surface,
                flex: "0 0 auto",
                boxShadow: "0 1px 2px rgba(10,14,24,0.04)",
                userSelect: "none",
              }}
            />
          ) : entry.kind === "markdown" || entry.kind === "html" ? (
            <KindThumb
              kind={entry.kind}
              preview={entry.textPreview}
              htmlPreview={entry.htmlPreview}
            />
          ) : (
            <RecentThumb />
          )}
          <div style={{ flex: 1, minWidth: 0 }}>
            <FilenameLine name={entry.name} />
            <div
              style={{
                font: `12.5px/1.4 ${T.mono}`,
                color: T.dim,
                letterSpacing: ".02em",
                marginTop: 5,
                display: "flex",
                alignItems: "center",
                gap: 8,
                flexWrap: "wrap",
              }}
            >
              <span>
                {entry.kind === "markdown"
                  ? "Markdown"
                  : entry.kind === "html"
                    ? "HTML"
                    : t("landing.recentPages", { count: entry.pages })}{" "}
                · {formatBytes(entry.size)}
              </span>
              {entry.textDirty ? (
                <span id={stateId} style={{ color: T.ink, font: "var(--opx-type-hint)" }}>
                  {entry.path || entry.webFileHandleId
                    ? t("documents.unsavedEdits")
                    : t("documents.unsavedCopy")}
                </span>
              ) : null}
              {needsAccess ? (
                <span
                  title={t("landing.recentNeedsAccessHint")}
                  style={{
                    color: T.accentText,
                    background: T.accentGhost,
                    border: `1px solid ${T.accentSoft}`,
                    borderRadius: 999,
                    padding: "1px 6px",
                    lineHeight: 1.3,
                  }}
                >
                  {t("landing.recentNeedsAccess")}
                </span>
              ) : null}
            </div>
          </div>
          <div
            style={{
              textAlign: "right",
              font: `500 12px/1.4 ${T.mono}`,
              color: T.dim,
              letterSpacing: ".02em",
              fontVariantNumeric: "tabular-nums",
              flex: "0 0 auto",
              // Fixed column so "刚刚" / "2 min ago" / "3 小时前" all
              // right-align at the same x across every row — gives the
              // list the grid feel it was missing.
              width: 88,
            }}
          >
            {formatRelative(entry.savedAt, now, labels)}
          </div>
        </button>
        <MiniIconBtn
          title={t("landing.forgetRecent", { name: entry.name })}
          onClick={(e) => {
            e.stopPropagation();
            // WebKit does not focus buttons activated by a pointer.
            if (e.currentTarget instanceof HTMLElement) {
              e.currentTarget.focus({ preventScroll: true });
            }
            onForget();
          }}
        >
          <Ic.x />
        </MiniIconBtn>
      </div>
    </div>
  );
}

function placeTooltip(point: TooltipPoint) {
  const viewportWidth = typeof window === "undefined" ? 1024 : window.innerWidth;
  const viewportHeight = typeof window === "undefined" ? 768 : window.innerHeight;
  const maxWidth = Math.min(420, Math.max(220, viewportWidth - 32));
  return {
    left: Math.max(16, Math.min(point.x + 14, viewportWidth - maxWidth - 16)),
    top: Math.max(16, Math.min(point.y + 16, viewportHeight - 96)),
    maxWidth,
  };
}
