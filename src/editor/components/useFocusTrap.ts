import { useEffect, type RefObject } from "react";

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "textarea:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
  "[contenteditable='true']",
].join(",");

// Module-level stack of active traps. When dialogs stack (e.g. a confirm
// modal above another modal) every mounted trap used to install its own
// document-level handler; they all ran on each Tab and fought over focus,
// yanking it back and forth and locking the keyboard. Only the most
// recently activated trap may act, so a single shared listener consults
// the top of this stack and everything below stays passive.
const trapStack: RefObject<HTMLElement | null>[] = [];

function onTrapKeyDown(event: KeyboardEvent) {
  if (event.key !== "Tab") return;
  if (!document.querySelector("[data-shiori-modal-open]")) return;
  const panel = trapStack[trapStack.length - 1]?.current;
  if (!panel) return;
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

export function useFocusTrap(
  panelRef: RefObject<HTMLElement | null>,
  enabled: boolean,
) {
  useEffect(() => {
    if (!enabled) return;
    trapStack.push(panelRef);
    if (trapStack.length === 1) {
      document.addEventListener("keydown", onTrapKeyDown, { capture: true });
    }
    return () => {
      // Remove by identity, not pop: traps may deactivate in any order
      // (a lower dialog can close while one above it stays open).
      const index = trapStack.lastIndexOf(panelRef);
      if (index !== -1) trapStack.splice(index, 1);
      if (trapStack.length === 0) {
        document.removeEventListener("keydown", onTrapKeyDown, {
          capture: true,
        });
      }
    };
  }, [enabled, panelRef]);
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
