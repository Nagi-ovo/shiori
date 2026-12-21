import { memo, useId, type CSSProperties, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { T } from "../../design/tokens";
import { toast } from "../toast";
import { Ic } from "./icons";
import { IconBtn } from "./ui";
import { k } from "../../platform/keys";
import { ShioriTile } from "../../brand/Mark";
import { CAPABILITIES, IS_ANDROID, IS_IOS, IS_MAC } from "../../platform";
import { WINDOW_CAPTION_WIDTH } from "../../platform/windowCaption";
import { useIsMobile, useIsPhone } from "../hooks/useIsMobile";
import { documentIdentityRow } from "./documentIdentityRow";
import { CompactTopBar } from "./CompactTopBar";
import { useToolbarHandoff } from "./toolbarFocus";
import { recordTabPerfRender } from "../../perf/tabPerf";
import type { DocumentKind } from "../../documents/types";

export type TopBarProps = {
  documentKind?: DocumentKind;
  fileName: string;
  meta: string;
  onOpenShortcuts: () => void;
  onOpenSettings: () => void;
  onOpen?: () => void;
  onOpenExport?: () => void;
  onToggleOutline?: () => void;
  onToggleThumbs?: () => void;
  navigatorOpen: boolean;
  onToggleTerminal?: () => void;
  onToggleBrowser?: () => void;
  onGoHome?: () => void;
  /** Closes the active document when compact layout hides the tab strip. */
  onCloseTab?: () => void;
  onFind?: () => void;
  onPrint?: () => void;
  exportNeedsAttention?: boolean;
  exportStatusLabel?: string;
  /**
   * Open workspace tabs. A phone shows either this bar's filename line or
   * the tab strip, never both — see documentIdentityRow. Defaults to the
   * single-document case, which is what a bar rendered outside a workspace
   * is showing.
   */
  tabCount?: number;
};

// The filename is a real button so the keyboard can copy it, but it must
// keep looking like the title it is: no chrome, inherits the bar's colour,
// and still the one element in the row that yields to an ellipsis.
const FILE_NAME_BUTTON_RESET: CSSProperties = {
  appearance: "none",
  background: "transparent",
  border: "none",
  borderRadius: 3,
  padding: 0,
  margin: 0,
  color: T.ink,
  textAlign: "left",
  cursor: "default",
  whiteSpace: "nowrap",
  overflow: "hidden",
  textOverflow: "ellipsis",
  minWidth: 0,
};

function TopBarComponent(props: TopBarProps) {
  const { fileName, meta, tabCount = 1 } = props;
  recordTabPerfRender("TopBar");
  const { t } = useTranslation();
  const isMobile = useIsMobile();
  const handoff = useToolbarHandoff();
  const metaId = useId();
  // Tablets are wide enough for the inline (desktop-style) filename; only true
  // phones / narrow windows drop it to a second line. See useIsPhone.
  const isPhone = useIsPhone();
  // On a phone this bar's second line and the tab strip are mutually
  // exclusive: whichever one is naming the document, the other is not shown.
  const identityRow = documentIdentityRow({
    isPhone,
    tabCount,
    hasFileName: fileName.length > 0,
  });
  const copyFileName = () => {
    navigator.clipboard.writeText(fileName).then(
      () => toast.show(t("meta.fileNameCopied")),
      () => toast.error(t("meta.fileNameCopyFailed")),
    );
  };
  // Full name first: when the ellipsis has eaten the middle of a long title
  // the tooltip is the only place the whole thing is readable.
  const copyFileNameTitle = `${fileName}\n${t("meta.copyFileName")}`;
  // With titleBarStyle: "Overlay" on macOS the traffic lights float on top
  // of the webview in the top-left; we reserve ~80px so the Home button
  // doesn't collide with them. `data-tauri-drag-region` makes the bar a
  // drag handle for moving the window — Tauri automatically ignores the
  // gesture on interactive children (buttons, inputs).
  const overlayPadLeft = CAPABILITIES.nativeWindowChrome && IS_MAC;
  const useHorizontalSafeArea =
    isMobile || IS_IOS || CAPABILITIES.mobileDocumentPicker;
  // iOS fills the variable from env(); the Android shell publishes the
  // status bar into it (the WebView sits under the bar edge to edge).
  const safeTop = IS_IOS || IS_ANDROID ? "var(--shiori-safe-top, 0px)" : "0px";
  const safeLeft = useHorizontalSafeArea ? "var(--shiori-safe-left, 0px)" : "0px";
  const safeRight = useHorizontalSafeArea ? "var(--shiori-safe-right, 0px)" : "0px";
  const padLeft = overlayPadLeft
    ? "82px"
    : isMobile
      ? `calc(8px + ${safeLeft})`
      : "16px";
  // Windows draws its caption buttons over the right end of this bar.
  const captionPad = CAPABILITIES.customWindowCaption ? WINDOW_CAPTION_WIDTH : 0;
  const padRight = isMobile
    ? `calc(${8 + captionPad}px + ${safeRight})`
    : `${14 + captionPad}px`;
  const inlineTitle = isPhone ? null : (
    <div
      data-tauri-drag-region
      style={{ display: "flex", alignItems: "baseline", gap: 10, minWidth: 0 }}
    >
      <button
        // Selection stays off for the whole bar (a selectable island
        // still gets swept up by drags starting next to it), so copying
        // the filename is an explicit action. A button rather than a
        // double-click span: it is focusable, Enter/Space fire the same
        // handler, and the tooltip carries the full name when the
        // ellipsis has eaten part of it.
        type="button"
        data-tool="filename"
        aria-label={isMobile ? copyFileNameTitle : undefined}
        aria-describedby={isMobile && meta ? metaId : undefined}
        title={copyFileNameTitle}
        onClick={copyFileName}
        style={{
          ...FILE_NAME_BUTTON_RESET,
          minWidth: isMobile ? 28 : 0,
          font: `500 15.5px/1.28 ${T.sans}`,
          // The filename is the ONLY thing here that gives way. A fixed
          // max-width plus a shrinkable meta had it backwards: the meta
          // wrapped to two lines first, grew the row, and squeezed the
          // name that had room to spare.
          flex: "1 1 auto",
        }}
      >
        {fileName}
      </button>
      <span
        id={metaId}
        style={{
          font: `10.5px/1.2 ${T.mono}`,
          color: T.dim,
          letterSpacing: ".04em",
          // "17 页 · 4.0 MB" is 14 characters; it never earns a second
          // line, and wrapping it is what pushed the filename around.
          flex: "0 0 auto",
          whiteSpace: "nowrap",
        }}
      >
        {meta}
      </span>
    </div>
  );
  return (
    <div
      key={isMobile ? "compact" : "wide"}
      ref={handoff}
      data-shiori-toolbar=""
      role={isMobile ? "banner" : undefined}
      data-tauri-drag-region
      className="shioriPrintHide"
      style={{
        borderBottom: `1px solid ${T.rule}`,
        background: T.cream,
        flex: "0 0 auto",
        boxSizing: "border-box",
        // The bar doubles as the window drag region; without this a drag
        // sweeps a text selection across the filename and meta labels.
        userSelect: "none",
        WebkitUserSelect: "none",
      }}
    >
      <div
        data-tauri-drag-region
        style={{
          height: `calc(48px + ${safeTop})`,
          display: "flex",
          alignItems: "center",
          gap: isMobile ? 0 : 12,
          padding: `${safeTop} ${padRight} 0 ${padLeft}`,
          boxSizing: "border-box",
        }}
      >
        {isMobile ? (
          <CompactTopBar actions={props} inlineTitle={inlineTitle} />
        ) : (
          <WideControls actions={props} inlineTitle={inlineTitle} />
        )}
      </div>
      {identityRow === "fileName" ? (
        <div
          data-shiori-file-name-row
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 8,
            padding: `0 calc(12px + ${safeRight}) 2px calc(12px + ${safeLeft})`,
            minWidth: 0,
            containerType: "inline-size",
          }}
        >
          <button
            type="button"
            data-tool="filename"
            aria-label={copyFileNameTitle}
            aria-describedby={meta ? metaId : undefined}
            title={copyFileNameTitle}
            onClick={copyFileName}
            style={{
              ...FILE_NAME_BUTTON_RESET,
              minWidth: 28,
              font: `500 12px/1.28 ${T.sans}`,
            }}
          >
            {fileName}
          </button>
          <span
            id={metaId}
            style={{
              font: `10px/1.2 ${T.mono}`,
              color: T.dim,
              letterSpacing: ".04em",
              whiteSpace: "nowrap",
            }}
          >
            {meta}
          </span>
        </div>
      ) : null}
    </div>
  );
}

function WideControls({
  actions,
  inlineTitle,
}: {
  actions: TopBarProps;
  inlineTitle: ReactNode;
}) {
  const { t } = useTranslation();
  const {
    onGoHome,
    onToggleThumbs,
    navigatorOpen,
    onToggleTerminal,
    onToggleBrowser,
    onFind,
    onOpen,
    onOpenShortcuts,
    onOpenSettings,
    onPrint,
    onOpenExport,
    exportNeedsAttention,
    exportStatusLabel,
  } = actions;
  const navigatorLabel = navigatorOpen ? t("navigator.collapse") : t("navigator.show");
  return (
    <>
      <button
        type="button"
        data-tool="home"
        onClick={onGoHome}
        disabled={!onGoHome}
        title={t("nav.home")}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 10,
          marginRight: 6,
          background: "transparent",
          border: "none",
          padding: "4px 6px",
          borderRadius: 6,
          cursor: onGoHome ? "pointer" : "default",
          color: T.ink,
          font: "inherit",
        }}
        onMouseEnter={(e) => {
          if (onGoHome) e.currentTarget.style.background = T.tint;
        }}
        onMouseLeave={(e) => {
          e.currentTarget.style.background = "transparent";
        }}
      >
        <ShioriTile size={24} radius={0.22} title={t("app.brand")} />
        <span
          style={{
            fontFamily: T.klee,
            fontWeight: 600,
            fontSize: 17.5,
            lineHeight: 1,
            color: T.ink,
            letterSpacing: "-.005em",
          }}
        >
          {t("app.brand")}
        </span>
      </button>
      <div style={{ width: 1, height: 18, background: T.rule, margin: "0 4px" }} />
      <IconBtn
        data-tool="thumbs"
        title={navigatorLabel}
        aria-label={navigatorLabel}
        aria-expanded={navigatorOpen}
        aria-controls="shiori-left-navigator"
        onClick={onToggleThumbs}
        disabled={!onToggleThumbs}
      >
        {navigatorOpen ? <Ic.navigatorClose /> : <Ic.navigatorOpen />}
      </IconBtn>
      {onToggleTerminal ? (
        <IconBtn title={t("nav.terminal")} onClick={onToggleTerminal}>
          <Ic.terminal />
        </IconBtn>
      ) : null}
      {onToggleBrowser ? (
        <IconBtn data-tool="browser" title={t("nav.browser")} onClick={onToggleBrowser}>
          <Ic.globe />
        </IconBtn>
      ) : null}
      {/* Tauri 2.10 only starts a native drag when the exact event target has
          the attribute. Mark the nested flex boxes too, otherwise their empty
          gutters turn into ordinary web content even though the bar is marked. */}
      <div
        data-tauri-drag-region
        style={{
          flex: 1,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          gap: 10,
          minWidth: 0,
        }}
      >
        {inlineTitle}
      </div>
      {onFind ? (
        <IconBtn data-tool="find" title={k(t("tooltips.find"))} onClick={onFind}>
          <Ic.search />
        </IconBtn>
      ) : null}
      {onOpen ? (
        <IconBtn data-tool="open" title={t("tabs.new")} onClick={onOpen}>
          <Ic.plus />
        </IconBtn>
      ) : null}
      <IconBtn title={t("nav.shortcuts")} onClick={onOpenShortcuts}>
        <Ic.kbd />
      </IconBtn>
      <IconBtn data-tool="settings" title={t("nav.settings")} onClick={onOpenSettings}>
        <Ic.settings />
      </IconBtn>
      <IconBtn title={k(t("nav.print"))} onClick={onPrint} disabled={!onPrint}>
        <Ic.printer />
      </IconBtn>
      <div style={{ width: 1, height: 18, background: T.rule, margin: "0 4px" }} />
      <IconBtn
        data-tool="export"
        tone="primary"
        onClick={onOpenExport}
        disabled={!onOpenExport}
        title={exportStatusLabel ?? t("nav.exportPdf")}
      >
        <Ic.download />
        {exportNeedsAttention ? (
          <span
            aria-hidden
            style={{
              width: 6,
              height: 6,
              borderRadius: 999,
              background: "#f4d674",
              boxShadow: "0 0 0 1px rgba(20,16,10,0.22)",
              marginLeft: -2,
            }}
          />
        ) : null}
        <span>{t("nav.export")}</span>
      </IconBtn>
    </>
  );
}

export const TopBar = memo(TopBarComponent);
