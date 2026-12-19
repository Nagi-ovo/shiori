import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useState } from "react";
import { T } from "../../design/tokens";
import { Ic } from "./icons";
import { TabOutline } from "./TabOutline";
import type { TabStripItem } from "./TabStrip";
import {
  ACTIVE_TAB_MIN_WIDTH,
  TAB_MAX_WIDTH,
  TAB_MIN_WIDTH,
  estimateTabWidth,
  splitTitleExtension,
} from "./tabStripLayout";

/** Tab height inside the 40px header band. */
export const TAB_HEIGHT = 34;
/** Radius of the active tab's concave bottom corners (its feet). */
export const TAB_FOOT = 7;
/** Radius of the active tab's top corners. */
export const TAB_RADIUS = 7;

export function SortableTab({
  tab,
  tabDomId,
  active,
  focusable,
  isMobile,
  onSelect,
  onArrow,
  onJumpEdge,
  onClose,
  registerRef,
  closeNamedLabel,
  dirtyLabel,
}: {
  tab: TabStripItem;
  tabDomId: string;
  active: boolean;
  focusable: boolean;
  isMobile: boolean;
  onSelect: (id: string) => void;
  onArrow: (offset: number) => void;
  onJumpEdge: (edge: "first" | "last") => void;
  onClose: (id: string) => void;
  registerRef: (node: HTMLButtonElement | null) => void;
  closeNamedLabel: string;
  dirtyLabel: string;
}) {
  const {
    attributes,
    isDragging,
    listeners,
    setNodeRef,
    transform,
    transition,
  } = useSortable({ id: tab.id });
  const [hovered, setHovered] = useState(false);
  const [focusedWithin, setFocusedWithin] = useState(false);
  const showClose = active || hovered || focusedWithin;
  const closeSize = isMobile ? 32 : 26;
  const { base, ext } = splitTitleExtension(tab.title);

  return (
    <div
      ref={setNodeRef}
      data-tab-id={tab.id}
      className={active ? "shioriTab shioriTabActive" : "shioriTab"}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocusCapture={() => setFocusedWithin(true)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setFocusedWithin(false);
        }
      }}
      style={{
        height: isMobile ? 36 : TAB_HEIGHT,
        flex: isMobile ? "0 0 auto" : "0 1 auto",
        minWidth: Math.min(
          active ? ACTIVE_TAB_MIN_WIDTH : TAB_MIN_WIDTH,
          estimateTabWidth(tab.title),
        ),
        maxWidth: isMobile ? 196 : TAB_MAX_WIDTH,
        display: "grid",
        gridTemplateColumns: showClose ? "minmax(0, 1fr) auto" : "minmax(0, 1fr)",
        alignItems: "center",
        gap: 2,
        border: "1px solid transparent",
        borderRadius: `${TAB_RADIUS}px ${TAB_RADIUS}px 0 0`,
        boxShadow: isDragging ? "0 4px 12px rgba(10,14,24,0.12)" : undefined,
        color: tab.unavailable ? T.dim : active ? T.ink : T.dim,
        padding: showClose ? "0 4px 0 0" : "0",
        position: "relative",
        font: `${active ? 600 : 500} 12.5px/1 ${T.sans}`,
        transform: CSS.Translate.toString(transform),
        transition,
        zIndex: isDragging ? 2 : active ? 1 : undefined,
      }}
    >
      {active || isDragging ? (
        <TabOutline radius={TAB_RADIUS} foot={TAB_FOOT} />
      ) : null}
      <button
        ref={registerRef}
        id={tabDomId}
        type="button"
        {...attributes}
        {...listeners}
        role="tab"
        aria-roledescription={undefined}
        aria-pressed={undefined}
        tabIndex={focusable ? 0 : -1}
        aria-selected={active}
        aria-controls={active ? `shiori-document-panel-${tab.id}` : undefined}
        aria-label={tab.title}
        title={tab.title}
        className="shioriTabButton"
        onClick={() => onSelect(tab.id)}
        // Spread after {...listeners} so we keep keyboard navigation, Delete
        // close, and Enter activation while handing Space and active drags back
        // to dnd-kit's KeyboardSensor.
        onKeyDown={(event) => {
          if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (isDragging) {
            listeners?.onKeyDown?.(event);
            return;
          }
          if (event.key === "ArrowLeft") {
            event.preventDefault();
            onArrow(-1);
            return;
          }
          if (event.key === "ArrowRight") {
            event.preventDefault();
            onArrow(1);
            return;
          }
          if (event.key === "Home") {
            event.preventDefault();
            onJumpEdge("first");
            return;
          }
          if (event.key === "End") {
            event.preventDefault();
            onJumpEdge("last");
            return;
          }
          if (event.key === "Delete") {
            event.preventDefault();
            event.stopPropagation();
            if (!event.repeat) onClose(tab.id);
            return;
          }
          if (event.key === " ") {
            listeners?.onKeyDown?.(event);
            return;
          }
          if (event.key !== "Enter") return;
          event.preventDefault();
          onSelect(tab.id);
        }}
        style={{
          appearance: "none",
          minWidth: 0,
          height: "100%",
          border: "none",
          borderRadius: `${TAB_RADIUS - 1}px ${showClose ? 4 : TAB_RADIUS - 1}px 0 0`,
          background: "transparent",
          color: "inherit",
          font: "inherit",
          padding: showClose ? "0 4px 0 12px" : "0 12px",
          display: "flex",
          alignItems: "center",
          gap: 6,
          cursor: isDragging ? "grabbing" : "pointer",
          textAlign: "left",
        }}
      >
        <span
          style={{
            minWidth: 0,
            flex: "1 1 auto",
            display: "flex",
            alignItems: "baseline",
          }}
        >
          <span
            style={{
              minWidth: 0,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              textAlign: "left",
              lineHeight: 1.28,
            }}
          >
            {base}
          </span>
          {ext ? (
            <span
              className="shioriTabExt"
              style={{
                flex: "none",
                fontWeight: 400,
                color: tab.unavailable ? T.dim : active ? T.ink2 : T.dim,
                opacity: 0.85,
                lineHeight: 1.28,
              }}
            >
              {ext}
            </span>
          ) : null}
        </span>
        {tab.dirty === true ? (
          <span
            aria-hidden="true"
            title={dirtyLabel}
            style={{
              width: 6,
              height: 6,
              flex: "0 0 6px",
              borderRadius: 999,
              background: T.accent,
            }}
          />
        ) : null}
      </button>
      {showClose ? (
        <button
          type="button"
          className="shioriTabClose"
          aria-label={closeNamedLabel}
          title={closeNamedLabel}
          onKeyDown={(event) => {
            // Keep annotation deletion and nudging off the independent Close button.
            if (event.key === "Delete" || event.key === "Backspace" || event.key.startsWith("Arrow")) {
              event.stopPropagation();
            }
          }}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            onClose(tab.id);
          }}
          style={{
            appearance: "none",
            width: closeSize,
            height: closeSize,
            flex: "0 0 auto",
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            border: "none",
            borderRadius: 6,
            background: "transparent",
            color: T.dim,
            padding: 0,
            cursor: "pointer",
          }}
        >
          <Ic.x width={12} height={12} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}
