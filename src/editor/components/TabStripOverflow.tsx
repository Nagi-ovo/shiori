import type { KeyboardEvent, RefObject } from "react";
import { useTranslation } from "react-i18next";
import { T } from "../../design/tokens";
import { DocumentPreviewSurface } from "./DocumentPreviewSurface";
import { Ic } from "./icons";
import type { TabStripItem, TabStripPreview } from "./TabStrip";
import { hasDocumentPreviewVisual } from "./documentPreview";
import { splitTitleExtension } from "./tabStripLayout";

export function TabStripOverflowMenu({
  overflow,
  overflowMenuAt,
  overflowMenuRef,
  pendingOverflowCloseIds,
  previewTargetId,
  overflowPreview,
  isMobile,
  onOverflowMenuKeyDown,
  onSelectTab,
  onCloseTab,
  onCloseAll,
  onShowPreview,
  onHidePreview,
}: {
  overflow: readonly TabStripItem[];
  overflowMenuAt: { x: number; y: number };
  overflowMenuRef: RefObject<HTMLDivElement | null>;
  pendingOverflowCloseIds: ReadonlySet<string>;
  previewTargetId: string | null;
  overflowPreview: TabStripPreview | null | undefined;
  isMobile: boolean;
  onOverflowMenuKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
  onSelectTab: (id: string) => void;
  onCloseTab: (id: string, index: number) => void;
  onCloseAll: () => void;
  onShowPreview: (id: string, immediate: boolean) => void;
  onHidePreview: (id?: string) => void;
}) {
  const { t } = useTranslation();

  return (
    <>
        <span
          role="status"
          aria-live="polite"
          style={{
            position: "absolute",
            width: 1,
            height: 1,
            padding: 0,
            margin: -1,
            overflow: "hidden",
            clip: "rect(0, 0, 0, 0)",
            whiteSpace: "nowrap",
            border: 0,
          }}
        >
          {t("tabs.overflowTitle", { count: overflow.length })}
        </span>
      <div
        ref={overflowMenuRef}
        role="menu"
        className="shioriTabOverflowMenu"
        aria-label={t("tabs.overflowMenuLabel")}
        onKeyDown={onOverflowMenuKeyDown}
        style={{
          // Fixed, not absolute: the strip clips its own box (overflowX
          // hidden), so a child menu could never hang below it.
          position: "fixed",
          left: overflowMenuAt.x,
          top: overflowMenuAt.y,
          zIndex: 60,
          width: 320,
          maxWidth: "calc(100vw - 16px)",
          maxHeight: "min(420px, calc(100vh - 56px))",
          display: "flex",
          flexDirection: "column",
          padding: 6,
          background: T.surface,
          border: `1px solid ${T.rule}`,
          borderRadius: 10,
          boxShadow: "0 18px 50px rgba(0,0,0,0.22)",
          color: T.ink,
        }}
      >
        <div
          role="presentation"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            minHeight: 30,
            padding: "0 8px 4px",
            color: T.dim,
            font: `600 10.5px/1 ${T.mono}`,
            letterSpacing: ".04em",
          }}
        >
          <span>{t("tabs.overflowMenuLabel")}</span>
          <span aria-hidden="true">{overflow.length}</span>
        </div>
        <div
          role="presentation"
          style={{
            minHeight: 0,
            overflowY: "auto",
            overscrollBehavior: "contain",
          }}
        >
          {overflow.map((tab, index) => {
            const { base, ext } = splitTitleExtension(tab.title);
            const closing = pendingOverflowCloseIds.has(tab.id);
            return (
              <div
                key={tab.id}
                role="presentation"
                onMouseEnter={() => onShowPreview(tab.id, false)}
                onMouseLeave={() => onHidePreview(tab.id)}
                onFocusCapture={() => onShowPreview(tab.id, true)}
                onBlurCapture={(event) => {
                  if (
                    !event.currentTarget.contains(
                      event.relatedTarget,
                    )
                  ) {
                    onHidePreview(tab.id);
                  }
                }}
                style={{
                  display: "grid",
                  gridTemplateColumns: "minmax(0, 1fr) 30px",
                  alignItems: "stretch",
                  gap: 2,
                }}
              >
                <button
                  type="button"
                  role="menuitem"
                  className="shioriTabOverflowMenuItem"
                  data-overflow-tab-select
                  aria-describedby={
                    previewTargetId === tab.id
                      ? "shiori-tab-overflow-preview"
                      : undefined
                  }
                  title={tab.title}
                  onClick={() => onSelectTab(tab.id)}
                  onPointerDown={(event) => event.stopPropagation()}
                  style={{
                    appearance: "none",
                    display: "flex",
                    alignItems: "baseline",
                    minWidth: 0,
                    minHeight: 32,
                    border: "none",
                    background: "transparent",
                    padding: "6px 8px",
                    borderRadius: 6,
                    cursor: "pointer",
                    textAlign: "left",
                    font: `500 12.5px/1.4 ${T.sans}`,
                    color: tab.unavailable ? T.dim : T.ink,
                  }}
                >
                  <span
                    style={{
                      minWidth: 0,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {base}
                  </span>
                  {ext ? (
                    <span style={{ flex: "none", color: T.dim, fontWeight: 400 }}>
                      {ext}
                    </span>
                  ) : null}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="shioriTabOverflowClose"
                  data-overflow-tab-close
                  aria-describedby={
                    previewTargetId === tab.id
                      ? "shiori-tab-overflow-preview"
                      : undefined
                  }
                  aria-busy={closing || undefined}
                  aria-disabled={closing || undefined}
                  aria-label={t("tabs.closeNamed", { title: tab.title })}
                  title={t("tabs.closeNamed", { title: tab.title })}
                  onClick={() => {
                    if (!closing) onCloseTab(tab.id, index);
                  }}
                  onPointerDown={(event) => event.stopPropagation()}
                  style={{
                    appearance: "none",
                    width: 30,
                    minHeight: 30,
                    alignSelf: "center",
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    border: "none",
                    borderRadius: 6,
                    background: "transparent",
                    color: T.dim,
                    cursor: closing ? "progress" : "pointer",
                    opacity: closing ? 0.62 : 1,
                    transition:
                      "transform 90ms ease, color 120ms ease, background 120ms ease",
                  }}
                >
                  {closing ? (
                    <Ic.ellipsis width={14} height={14} />
                  ) : (
                    <Ic.x width={14} height={14} />
                  )}
                </button>
              </div>
            );
          })}
        </div>
        <div
          role="separator"
          style={{
            height: 1,
            flex: "none",
            margin: "5px 4px",
            background: T.rule,
          }}
        />
        <button
          type="button"
          role="menuitem"
          className="shioriTabOverflowBatch"
          aria-busy={pendingOverflowCloseIds.size > 0 || undefined}
          aria-disabled={pendingOverflowCloseIds.size > 0 || undefined}
          onClick={onCloseAll}
          onPointerDown={(event) => event.stopPropagation()}
          style={{
            appearance: "none",
            width: "100%",
            minHeight: 34,
            display: "flex",
            alignItems: "center",
            gap: 8,
            border: "none",
            borderRadius: 6,
            background: "transparent",
            color: T.ink2,
            padding: "6px 8px",
            cursor: pendingOverflowCloseIds.size > 0 ? "progress" : "pointer",
            opacity: pendingOverflowCloseIds.size > 0 ? 0.62 : 1,
            textAlign: "left",
            font: `600 12px/1.3 ${T.sans}`,
            transition:
              "transform 90ms ease, color 120ms ease, background 120ms ease",
          }}
        >
          <Ic.x width={14} height={14} />
          <span>{t("tabs.closeOverflow", { count: overflow.length })}</span>
        </button>
      </div>
      {previewTargetId && !isMobile ? (
        <OverflowPreviewCard
          item={overflow.find((tab) => tab.id === previewTargetId) ?? null}
          preview={overflowPreview}
          menuX={overflowMenuAt.x}
          menuY={overflowMenuAt.y}
        />
      ) : null}
    </>
  );
}

function OverflowPreviewCard({
  item,
  preview,
  menuX,
  menuY,
}: {
  item: TabStripItem | null;
  preview: TabStripPreview | null | undefined;
  menuX: number;
  menuY: number;
}) {
  const { t } = useTranslation();
  if (!item || window.innerWidth < 648) return null;
  const width = 300;
  const gap = 8;
  const menuWidth = 320;
  const right = menuX + menuWidth + gap;
  const leftCandidate = menuX - width - gap;
  const left =
    right + width <= window.innerWidth - 8
      ? right
      : leftCandidate >= 8
        ? leftCandidate
        : null;
  if (left === null) return null;
  const top = Math.max(8, Math.min(menuY, window.innerHeight - 314));
  const zoom = preview?.scale
    ? `${Math.round(preview.scale * 100)}%`
    : undefined;
  const detail = preview?.pageNumber
    ? t("tabs.previewPage", { page: preview.pageNumber, zoom: zoom ?? "—" })
    : zoom
      ? t("tabs.previewPosition", { zoom })
      : t("tabs.previewPositionUnknown");

  return (
    <div
      id="shiori-tab-overflow-preview"
      role="tooltip"
      aria-label={`${t("tabs.previewLabel", { title: item.title })} · ${detail}`}
      style={{
        position: "fixed",
        left,
        top,
        zIndex: 60,
        width,
        maxHeight: "min(306px, calc(100vh - 16px))",
        padding: 6,
        border: `1px solid ${T.rule}`,
        borderRadius: 12,
        background: T.surface,
        boxShadow: "0 18px 50px rgba(0,0,0,0.22)",
        color: T.ink,
        pointerEvents: "none",
        overflow: "hidden",
      }}
    >
      {hasDocumentPreviewVisual(preview) ? (
        <DocumentPreviewSurface
          preview={preview}
          height={220}
          htmlScale={0.36}
        />
      ) : (
        <div
          style={{
            height: 220,
            borderRadius: 6,
            overflow: "hidden",
            background: T.paper,
            boxShadow: "0 0 0 1px rgba(0,0,0,0.10)",
            position: "relative",
          }}
        >
          <div
            aria-hidden="true"
            style={{
              position: "absolute",
              inset: 0,
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              gap: 10,
              color: T.dim,
              font: `500 11px/1.4 ${T.sans}`,
            }}
          >
            <Ic.viewPages width={28} height={28} />
            <span>
              {preview === undefined
                ? t("tabs.previewLoading")
                : t("tabs.previewUnavailable")}
            </span>
          </div>
        </div>
      )}
      <div style={{ padding: "9px 8px 5px", minWidth: 0 }}>
        <div
          style={{
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            font: `600 12.5px/1.35 ${T.sans}`,
          }}
        >
          {item.title}
        </div>
        <div
          style={{
            marginTop: 3,
            color: T.dim,
            font: `500 10.5px/1.3 ${T.mono}`,
          }}
        >
          {detail}
        </div>
      </div>
    </div>
  );
}
