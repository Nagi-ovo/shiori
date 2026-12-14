import { useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { T } from "../../design/tokens";
import { useIsPhone } from "../hooks/useIsMobile";
import { useEditorStore } from "../store/store";
import {
  ANNOTATE_BUTTON_SIZE,
  FLOATING_INSPECTOR_EDGE_GAP,
  getFloatingInspectorBottomInset,
  subscribeFloatingInspectorBottomInset,
} from "./floatingInspectorLayout";
import "./findPanel.css";

/** Keep the input mounted while moving it out of a first-page hit's way.
 * Only the panel itself receives clicks. The space below it belongs to the PDF. */
export function FindPanelFrame({ children }: { children: ReactNode }) {
  const area = useRef<HTMLDivElement>(null);
  const edge = useEditorStore((s) => s.searchPanelEdge);
  const isPhone = useIsPhone();
  const inspector = useSyncExternalStore(
    subscribeFloatingInspectorBottomInset,
    getFloatingInspectorBottomInset,
  );

  useLayoutEffect(() => {
    const node = area.current;
    const viewport = window.visualViewport;
    if (!node) return;
    // Some phone keyboards shrink the visual viewport alone. Adjust the
    // overlay without resizing the reader or issuing another page jump.
    const update = () => {
      const top = viewport?.offsetTop ?? 0;
      const keyboard = viewport ? window.innerHeight - viewport.height - top : 0;
      const controls = isPhone ? inspector + ANNOTATE_BUTTON_SIZE + FLOATING_INSPECTOR_EDGE_GAP : 0;
      // Leave the pencil available unless stacking both would crowd the hit.
      const room = Math.max(0, window.innerHeight - 320);
      const bottom = Math.max(0, keyboard, Math.min(room, controls));
      node.style.setProperty("--find-inset-top", `${top}px`);
      node.style.setProperty("--find-inset-bottom", `${bottom}px`);
    };
    update();
    viewport?.addEventListener("resize", update);
    viewport?.addEventListener("scroll", update);
    return () => {
      viewport?.removeEventListener("resize", update);
      viewport?.removeEventListener("scroll", update);
    };
  }, [inspector, isPhone]);

  return (
    <div ref={area} className="shioriFindArea shioriPrintHide" data-edge={edge}>
      <div
        data-shiori-find-panel
        style={{
          pointerEvents: "auto",
          background: T.cream,
          border: `1px solid ${T.rule}`,
          borderRadius: 4,
          boxShadow: "0 18px 48px rgba(20,16,10,0.18), 0 1px 3px rgba(20,16,10,0.08)",
          overflow: "hidden",
        }}
      >
        {children}
      </div>
    </div>
  );
}
