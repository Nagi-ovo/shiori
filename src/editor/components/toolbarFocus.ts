import { useCallback, useRef } from "react";

// A dialog can outlive the toolbar that opened it. Keep the original
// workspace so closing Settings never moves focus into another document.
export function rememberSettingsFallback(opener: HTMLElement) {
  if (!opener.matches('button[data-tool="settings"], button[data-tool="more"]')) return;
  const workspace = opener.closest("[data-shiori-toolbar]")?.parentElement;
  if (!workspace) return;
  return () => workspace.querySelector<HTMLButtonElement>(
    '[data-shiori-toolbar] button:is([data-tool="settings"], [data-tool="more"]):not(:disabled)',
  );
}

export function restoreToolbarFocus({
  row,
  previous,
}: {
  row: HTMLElement | null;
  previous: HTMLButtonElement | null;
}) {
  // Never take focus from an input, a newly opened dialog, or a control
  // that survived the resize.
  if (!row || !previous || previous.isConnected || document.activeElement !== document.body) return;
  const buttons = Array.from(row.querySelectorAll<HTMLButtonElement>("button[data-tool]"))
    .filter((button) => !button.disabled);
  const destination = buttons.find((button) => button.dataset.tool === previous.dataset.tool)
    ?? buttons.find((button) => button.dataset.tool === "more")
    ?? buttons[0];
  destination?.focus({ preventScroll: true });
}

/** At the desktop breakpoint the whole row is replaced, including More. */
export function useToolbarHandoff() {
  const lost = useRef<HTMLButtonElement | null>(null);
  return useCallback((row: HTMLDivElement | null) => {
    if (!row) return;
    const previous = lost.current;
    lost.current = null;
    // Wait for the compact layout to measure the space inside the window
    // insets before looking for the corresponding button.
    const frame = previous && window.requestAnimationFrame(() => {
      restoreToolbarFocus({ row, previous });
    });
    return () => {
      if (frame !== null) window.cancelAnimationFrame(frame);
      const active = document.activeElement;
      if (active instanceof HTMLButtonElement && row.contains(active)) {
        lost.current = active;
      }
    };
  }, []);
}
