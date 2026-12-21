import { useEffect, useLayoutEffect, useState, type RefObject } from "react";
import { dismissUndoNotice } from "../undoableEdits";

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "textarea:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
  "[contenteditable='true']",
].join(",");

// Only the foremost dialog owns Tab and the background. A second dialog
// may open in a region which the first one already made inert.
const panels: HTMLElement[] = [];
const isolated = new Set<HTMLElement>();
let observer: MutationObserver | null = null;

/** Document commands also yield to dialogs with their own focus handling,
 * such as the workspace switcher. Paste can target the window itself. */
export function isModalOpen(): boolean {
  return panels.some((panel) => panel.isConnected) ||
    document.querySelector('[aria-modal="true"], [data-shiori-modal-open]') !== null;
}

function updateBackground() {
  observer?.disconnect();
  const panel = panels.at(-1);
  const background = new Set<HTMLElement>();
  if (panel?.isConnected) {
    let branch = panel.closest<HTMLElement>("[data-shiori-modal-open]") ?? panel;
    while (branch !== document.body && branch.parentElement) {
      const parent = branch.parentElement;
      // Watch only siblings along this path. Rendering PDF pages and editing
      // controls inside the dialog should never cause a document-wide walk.
      observer?.observe(parent, { childList: true });
      for (const sibling of parent.children) {
        if (
          sibling !== branch &&
          sibling instanceof HTMLElement &&
          !sibling.hasAttribute("data-shiori-stays-live")
        ) {
          background.add(sibling);
        }
      }
      branch = parent;
    }
  }

  // Keep existing marks in place between stacked dialogs. Release removed
  // nodes too, since React or a portal can reuse them in the active layer.
  for (const node of isolated) {
    if (background.has(node)) continue;
    node.inert = false;
    isolated.delete(node);
  }
  for (const node of background) {
    if (node.inert) continue;
    node.inert = true;
    isolated.add(node);
  }
}

function onTrapKeyDown(event: KeyboardEvent) {
  if (event.key !== "Tab") return;
  const panel = panels.at(-1);
  if (!panel?.isConnected) return;
  const stops = tabStops(panel);
  const first = stops.at(0);
  const last = stops.at(-1);
  if (!first || !last) {
    event.preventDefault();
    panel.focus({ preventScroll: true });
    return;
  }
  const active = document.activeElement;
  if (active && active !== panel && panel.contains(active)) {
    // A programmatically focused alert can sit beyond the last tab stop.
    // Let the browser move whenever there's still a control in this direction.
    const edge = event.shiftKey ? first : last;
    const direction = event.shiftKey
      ? window.Node.DOCUMENT_POSITION_PRECEDING
      : window.Node.DOCUMENT_POSITION_FOLLOWING;
    if (active.compareDocumentPosition(edge) & direction) return;
  }

  event.preventDefault();
  // On entry the panel itself has focus. Reveal the target as native Tab
  // would, even when the other end of Settings is several screens away.
  (event.shiftKey ? last : first).focus();
}

export function useModalFocus({
  panel,
  active = true,
  rememberFallback,
}: {
  panel: RefObject<HTMLElement | null>;
  active?: boolean;
  rememberFallback?: (opener: HTMLElement) => (() => HTMLElement | null) | undefined;
}) {
  // Capture before mounting children with autoFocus or hiding the opener.
  const [returnTarget] = useState(() => {
    const opener = typeof document === "undefined" ? null : document.activeElement;
    if (!opener || !(opener instanceof HTMLElement)) return null;
    const fallback = rememberFallback?.(opener);
    return () => (opener.isConnected ? opener : fallback?.());
  });

  useLayoutEffect(() => {
    const node = panel.current;
    if (!active || !node) return;
    panels.push(node);
    if (panels.length === 1) {
      dismissUndoNotice();
      observer = new MutationObserver(updateBackground);
      document.addEventListener("keydown", onTrapKeyDown, { capture: true });
    }
    updateBackground();
    return () => {
      const index = panels.lastIndexOf(node);
      if (index !== -1) panels.splice(index, 1);
      updateBackground();
      if (panels.length === 0) {
        observer = null;
        document.removeEventListener("keydown", onTrapKeyDown, { capture: true });
      }
    };
  }, [active, panel]);

  // An upper dialog can temporarily suspend a panel. Only return to its
  // opener on unmount, after any lower panel has resumed.
  useEffect(() => {
    return () => {
      const target = returnTarget?.();
      if (!target?.isConnected) return;
      const current = panels.at(-1);
      if (current && !current.contains(target)) return;
      target.focus({ preventScroll: true });
      // A resize can push the opener below the fold in a lower dialog.
      // Reveal it there without changing the reader's position on close.
      if (current && document.activeElement === target) {
        target.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
    };
  }, [returnTarget]);
}

function isAvailable(element: HTMLElement) {
  if (element.tabIndex < 0 || element.matches(":disabled, input[type=hidden]")) {
    return false;
  }
  if (element.closest("[hidden], [inert], [aria-hidden=true]")) return false;
  // Opacity is intentional for native radios beneath a custom label.
  if (typeof element.checkVisibility === "function") {
    return element.checkVisibility({ visibilityProperty: true });
  }
  return (
    element.getClientRects().length > 0 &&
    window.getComputedStyle(element).visibility === "visible"
  );
}

function tabStops(panel: HTMLElement): HTMLElement[] {
  const controls = Array.from(
    panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
  ).filter(isAvailable);
  // When the export actions are disabled, a group can be the first or
  // last stop. Wrap onto its selection without changing the user's choice.
  const checked = controls.filter(
    (control): control is HTMLInputElement =>
      control instanceof HTMLInputElement &&
      control.type === "radio" &&
      control.checked &&
      control.name !== "",
  );
  return controls.filter((control) => {
    if (!(control instanceof HTMLInputElement) || control.type !== "radio") {
      return true;
    }
    return (
      control.checked ||
      !checked.some(
        (radio) => radio.form === control.form && radio.name === control.name,
      )
    );
  });
}
