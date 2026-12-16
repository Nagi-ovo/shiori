import { useEffect, useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { WINDOW_LAYERS } from "../../design/tokens";
import { CAPABILITIES } from "../../platform";
import { Ic } from "./icons";
import { useEscapeClose } from "./useEscapeClose";
import { useModalFocus } from "./useModalFocus";
import "./Modal.css";

type ModalProps = {
  children: ReactNode;
  onClose: () => void;
  title: string;
  subtitle?: string;
  footer?: ReactNode;
  width?: number;
  closeDisabled?: boolean;
  hideClose?: boolean;
  /** For reading a document, give scrolling keys to the body on entry. */
  focusBody?: boolean;
};

// The panel stays the only scroll target, even when a filename alone is
// taller than the screen. Pinning a bar never changes its measured size.
function fitPanel({
  panel,
  header,
  body,
  footer,
}: {
  panel: HTMLElement;
  header: HTMLElement;
  body: HTMLElement;
  footer: HTMLElement | null;
}) {
  let topInset = 0;
  let bottomInset = 0;

  function revealFocus() {
    const field = document.activeElement;
    // Respect the reading position in a guide or a long filename focused
    // for context. An alert, unlike that static text, needs immediate attention.
    if (!(field instanceof HTMLElement) || field === body || !panel.contains(field)) return;
    if (field.tabIndex < 0 && !field.matches('[role="alert"]')) return;
    if (topInset && header.contains(field)) return;
    if (bottomInset && footer?.contains(field)) return;
    const available = panel.clientHeight - topInset - bottomInset;
    if (available <= 0) return;
    // Keep a short form together, including its feedback and submit button.
    const form = field.closest("form");
    const group = form && body.contains(form) ? form.getBoundingClientRect() : null;
    const box = group && group.height <= available ? group : field.getBoundingClientRect();
    const gap = Math.min(8, Math.max(0, (available - box.height) / 2));
    const start = panel.getBoundingClientRect().top + panel.clientTop + topInset + gap;
    const end = start + available - 2 * gap;
    if (box.top < start || box.height > available) {
      panel.scrollTop += box.top - start;
    } else if (box.bottom > end) {
      panel.scrollTop += box.bottom - end;
    }
  }

  // A newly focused warning may appear above the current scroll position
  // without resizing the panel. Ordinary clicks and Tab use native scrolling.
  function showWarning(event: FocusEvent) {
    if (event.target instanceof Element && event.target.matches('[role="alert"]')) {
      revealFocus();
    }
  }

  function measure() {
    const height = panel.clientHeight;
    const heading = header.offsetHeight;
    const actions = footer?.offsetHeight ?? 0;
    // Leave most of the viewport to the content. A compact action row can
    // stay available even when the title and filename need to scroll.
    const pinBoth = heading + actions <= height * 0.45;
    const pinFooter = pinBoth || actions <= height * 0.25;
    header.toggleAttribute("data-pinned", pinBoth);
    footer?.toggleAttribute("data-pinned", pinFooter);
    topInset = pinBoth ? heading : 0;
    bottomInset = pinFooter ? actions : 0;
    panel.style.setProperty("--modal-header", `${topInset}px`);
    panel.style.setProperty("--modal-footer", `${bottomInset}px`);
    revealFocus();
  }

  // Without measurements the entire panel can still scroll normally.
  const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
  if (observer) {
    measure();
    observer.observe(panel);
    observer.observe(header);
    if (footer) observer.observe(footer);
  }
  panel.addEventListener("focusin", showWarning);
  return () => {
    observer?.disconnect();
    panel.removeEventListener("focusin", showWarning);
  };
}

export function Modal({
  children,
  onClose,
  title,
  subtitle,
  footer,
  width = 520,
  closeDisabled = false,
  hideClose = false,
  focusBody = false,
}: ModalProps) {
  const { t } = useTranslation();
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const footerRef = useRef<HTMLDivElement>(null);
  const hasFooter = !!footer;
  useEscapeClose(!closeDisabled, onClose);
  useModalFocus({ panel: panelRef });

  useLayoutEffect(() => {
    const panel = panelRef.current;
    const header = headerRef.current;
    const body = bodyRef.current;
    if (panel && header && body) {
      return fitPanel({ panel, header, body, footer: footerRef.current });
    }
  }, [hasFooter]);

  useEffect(() => {
    const panel = panelRef.current;
    if (panel && !panel.contains(document.activeElement)) {
      const target = focusBody ? bodyRef.current : panel;
      target?.focus({ preventScroll: true });
    }
  }, [focusBody]);

  // A drag from the panel to the backdrop ends in a click on their common
  // ancestor. Only a gesture that started on the backdrop can dismiss it.
  const backdropPress = useRef(false);
  return (
    <div
      onPointerDown={(event) => {
        backdropPress.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        if (!closeDisabled && event.target === event.currentTarget && backdropPress.current) {
          onClose();
        }
      }}
      data-shiori-modal-open=""
      className="shioriModalBackdrop"
      style={{ zIndex: WINDOW_LAYERS.dialog }}
    >
      {CAPABILITIES.nativeWindowChrome ? (
        // The modal covers the normal window drag handle. Keep its
        // replacement behind the panel and above the inert background.
        <div
          data-tauri-drag-region
          aria-hidden="true"
          style={{ position: "absolute", top: 0, left: 0, right: 0, height: 48 }}
        />
      ) : null}
      <div
        ref={panelRef}
        className="shioriModalPanel"
        onClick={(event) => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        style={{ width }}
      >
        <div className="shioriModalHeader" ref={headerRef}>
          {!hideClose && (
            <button
              type="button"
              className="shioriModalClose"
              onClick={onClose}
              title={t("common.close")}
              disabled={closeDisabled}
            >
              <Ic.x />
            </button>
          )}
          <h2 id={titleId}>{title}</h2>
          {subtitle && <div className="shioriModalSubtitle">{subtitle}</div>}
        </div>
        <div
          ref={bodyRef}
          className="shioriModalBody"
          role={focusBody ? "document" : undefined}
          aria-labelledby={focusBody ? titleId : undefined}
          tabIndex={focusBody ? 0 : undefined}
        >
          {children}
        </div>
        {hasFooter && <div ref={footerRef} className="shioriModalFooter">{footer}</div>}
      </div>
    </div>
  );
}
