import {
  DndContext,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  horizontalListSortingStrategy,
  sortableKeyboardCoordinates,
} from "@dnd-kit/sortable";
import { memo, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { DocumentKind } from "../../documents/types";
import { T } from "../../design/tokens";
import { Ic } from "./icons";
import { useIsMobile } from "../hooks/useIsMobile";
import { HEADER_BAND_HEIGHT } from "./navigatorLayout";
import {
  TAB_GAP,
  planTabStrip,
} from "./tabStripLayout";
import { useEscapeClose } from "./useEscapeClose";
import { isModalOpen } from "./useModalFocus";
import type { DocumentPreviewData } from "./documentPreview";
import { TabStripOverflowMenu } from "./TabStripOverflow";
import { SortableTab, TAB_FOOT, TAB_HEIGHT } from "./TabStripTab";

export type TabStripItem = {
  id: string;
  kind: DocumentKind;
  title: string;
  dirty?: boolean;
  unavailable?: boolean;
  updatedAt?: number;
};

export type TabStripPreview = DocumentPreviewData;

type Props = {
  tabs: TabStripItem[];
  activeTabId: string | null;
  onSelect: (id: string) => void;
  onClose: (id: string) => void | Promise<void>;
  onPreviewRequest?: (id: string) => Promise<TabStripPreview | null>;
  onReorder: (activeId: string, overId: string) => void;
  onNew: () => void;
};

const VISUALLY_HIDDEN_TABLIST: React.CSSProperties = {
  position: "absolute",
  width: 1,
  height: 1,
  padding: 0,
  margin: -1,
  overflow: "hidden",
  clip: "rect(0, 0, 0, 0)",
  whiteSpace: "nowrap",
  border: 0,
};

const STRIP_CSS = `
.shioriTab { container-type: inline-size; }
@container (max-width: 119px) {
  .shioriTabExt { display: none; }
}
.shioriTabButton,
.shioriTabClose,
.shioriTabNew,
.shioriTabOverflowTrigger,
.shioriTabOverflowMenu button {
  -webkit-tap-highlight-color: transparent;
}
.shioriTabClose:hover,
.shioriTabClose:focus-visible,
.shioriTabNew:hover,
.shioriTabNew:focus-visible,
.shioriTabOverflowTrigger:hover,
.shioriTabOverflowTrigger:focus-visible,
.shioriTabOverflowMenuItem:hover,
.shioriTabOverflowMenuItem:focus-visible,
.shioriTabOverflowClose:hover,
.shioriTabOverflowClose:focus-visible,
.shioriTabOverflowBatch:hover,
.shioriTabOverflowBatch:focus-visible {
  background: ${T.hoverTint} !important;
  color: ${T.ink} !important;
}
.shioriTabButton:focus-visible,
.shioriTabClose:focus-visible,
.shioriTabNew:focus-visible,
.shioriTabOverflowTrigger:focus-visible,
.shioriTabOverflowMenuItem:focus-visible,
.shioriTabOverflowClose:focus-visible,
.shioriTabOverflowBatch:focus-visible {
  outline: 2px solid ${T.accentText};
  outline-offset: -2px;
}
.shioriTabOverflowClose:active,
.shioriTabOverflowBatch:active {
  transform: scale(0.96);
}
`;

function TabStripComponent({
  tabs,
  activeTabId,
  onSelect,
  onClose,
  onPreviewRequest,
  onReorder,
  onNew,
}: Props) {
  const { t } = useTranslation();
  const isMobile = useIsMobile();
  const tabIdPrefix = useId();
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, {
      activationConstraint: { delay: 220, tolerance: 8 },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );
  const rootRef = useRef<HTMLDivElement | null>(null);
  const stripRef = useRef<HTMLDivElement | null>(null);
  const tabRefs = useRef(new Map<string, HTMLButtonElement>());
  const overflowButtonRef = useRef<HTMLButtonElement | null>(null);
  const overflowMenuRef = useRef<HTMLDivElement | null>(null);
  const newButtonRef = useRef<HTMLButtonElement | null>(null);
  const overflowCloseQueueRef = useRef<Promise<void>>(Promise.resolve());
  const focusAfterCloseRef = useRef<{ id: string; index: number } | null>(null);
  const focusedTab = useRef<HTMLElement | null>(null);
  const previewTimerRef = useRef<number | null>(null);
  const previewRequestRef = useRef(0);
  const previewIntentRef = useRef<string | null>(null);
  const [stripWidth, setStripWidth] = useState(0);
  const [pendingOverflowCloseIds, setPendingOverflowCloseIds] = useState(
    () => new Set<string>(),
  );
  const [overflowMenuAt, setOverflowMenuAt] = useState<{
    x: number;
    y: number;
  } | null>(null);
  const [previewTargetId, setPreviewTargetId] = useState<string | null>(null);
  const [overflowPreview, setOverflowPreview] = useState<
    TabStripPreview | null | undefined
  >(undefined);
  const overflowOpen = overflowMenuAt !== null;
  const hasTabs = tabs.length > 0;

  useEffect(() => {
    const el = stripRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) setStripWidth(entry.contentRect.width);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasTabs]);

  // The measured strip already excludes the separate New button.
  const available = Math.max(0, stripWidth - TAB_FOOT * 2);
  const { visible, overflow } = isMobile
    ? { visible: tabs, overflow: [] }
    : stripWidth > 0
      ? planTabStrip(tabs, activeTabId, available)
      : { visible: tabs, overflow: [] };

  useEffect(() => {
    if (!isMobile || !activeTabId) return;
    const activeTab = tabRefs.current.get(activeTabId)?.parentElement;
    if (typeof activeTab?.scrollIntoView !== "function") return;
    activeTab.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeTabId, isMobile, visible.length]);

  useEffect(() => {
    if (!overflowOpen) return;
    const dismiss = () => {
      if (previewTimerRef.current !== null) {
        window.clearTimeout(previewTimerRef.current);
        previewTimerRef.current = null;
      }
      previewRequestRef.current += 1;
      previewIntentRef.current = null;
      setPreviewTargetId(null);
      setOverflowPreview(undefined);
      setOverflowMenuAt(null);
    };
    window.addEventListener("pointerdown", dismiss);
    window.addEventListener("blur", dismiss);
    return () => {
      window.removeEventListener("pointerdown", dismiss);
      window.removeEventListener("blur", dismiss);
    };
  }, [overflowOpen]);

  useEscapeClose(overflowOpen, () => {
    if (previewTimerRef.current !== null) {
      window.clearTimeout(previewTimerRef.current);
      previewTimerRef.current = null;
    }
    previewRequestRef.current += 1;
    previewIntentRef.current = null;
    setPreviewTargetId(null);
    setOverflowPreview(undefined);
    setOverflowMenuAt(null);
    overflowButtonRef.current?.focus({ preventScroll: true });
  });

  useEffect(() => {
    if (!overflowOpen) return;
    overflowMenuRef.current
      ?.querySelector<HTMLButtonElement>("[data-overflow-tab-select]")
      ?.focus({ preventScroll: true });
  }, [overflowOpen]);

  useEffect(
    () => () => {
      if (previewTimerRef.current !== null) {
        window.clearTimeout(previewTimerRef.current);
      }
      previewRequestRef.current += 1;
    },
    [],
  );

  // Follow the actual removal, including delayed close confirmations and
  // workspace shortcuts. A canceled close must never steal focus later.
  useLayoutEffect(() => {
    const previous = focusedTab.current;
    if (!previous || previous.isConnected) return;
    focusedTab.current = null;
    if (document.activeElement !== document.body || isModalOpen()) return;
    const tab = tabRefs.current.get(activeTabId ?? visible[0]?.id ?? "");
    (tab ?? newButtonRef.current)?.focus({ preventScroll: true });
  });

  useLayoutEffect(() => {
    const root = rootRef.current;
    return () => {
      // Going from two tabs to one replaces the entire strip on phones.
      if (!root?.contains(document.activeElement)) return;
      const shell = root.closest("[data-shiori-document-row]")?.parentElement;
      window.queueMicrotask(() => {
        if (document.activeElement !== document.body || !shell?.isConnected || isModalOpen()) return;
        shell.querySelector<HTMLButtonElement>('[data-shiori-toolbar] [data-tool="filename"]')
          ?.focus({ preventScroll: true });
      });
    };
  }, []);

  const overflowIds = overflow.map((tab) => tab.id).join("\u0000");
  useLayoutEffect(() => {
    const pendingFocus = focusAfterCloseRef.current;
    if (
      !pendingFocus ||
      overflowIds.split("\u0000").includes(pendingFocus.id)
    ) {
      return;
    }
    focusAfterCloseRef.current = null;
    const closeButtons = Array.from(
      overflowMenuRef.current?.querySelectorAll<HTMLButtonElement>(
        "[data-overflow-tab-close]",
      ) ?? [],
    );
    const nextClose =
      closeButtons[Math.min(pendingFocus.index, closeButtons.length - 1)];
    if (nextClose) {
      nextClose.focus({ preventScroll: true });
      return;
    }
    tabRefs.current.get(activeTabId ?? "")?.focus({ preventScroll: true });
    if (document.activeElement === document.body) {
      newButtonRef.current?.focus({ preventScroll: true });
    }
  }, [activeTabId, overflowIds]);

  useEffect(() => {
    if (!overflowOpen || overflow.length > 0) return;
    window.queueMicrotask(() => setOverflowMenuAt(null));
  }, [overflow.length, overflowOpen]);

  if (tabs.length === 0) return null;

  const onDragEnd = (event: DragEndEvent) => {
    const overId = event.over?.id;
    if (!overId || event.active.id === overId) return;
    onReorder(String(event.active.id), String(overId));
  };
  const focusableTabId = activeTabId ?? visible[0]?.id ?? null;
  const selectAndFocus = (next: TabStripItem | undefined) => {
    if (!next) return;
    onSelect(next.id);
    window.requestAnimationFrame(() => {
      tabRefs.current.get(next.id)?.focus({ preventScroll: true });
    });
  };
  const selectByOffset = (fromId: string, offset: number) => {
    const index = visible.findIndex((tab) => tab.id === fromId);
    if (index < 0) return;
    selectAndFocus(visible[(index + offset + visible.length) % visible.length]);
  };
  const selectEdge = (edge: "first" | "last") => {
    selectAndFocus(edge === "first" ? visible[0] : visible[visible.length - 1]);
  };
  const onOverflowMenuKeyDown = (
    event: React.KeyboardEvent<HTMLDivElement>,
  ) => {
    const buttons = Array.from(
      overflowMenuRef.current?.querySelectorAll<HTMLButtonElement>("button") ??
        [],
    );
    if (buttons.length === 0) return;
    const current = buttons.findIndex((button) => button === document.activeElement);
    let next = current;
    if (event.key === "ArrowDown") next = (current + 1) % buttons.length;
    else if (event.key === "ArrowUp") {
      next = (current - 1 + buttons.length) % buttons.length;
    } else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = buttons.length - 1;
    else return;
    event.preventDefault();
    buttons[next]?.focus();
  };
  const queueOverflowClose = (id: string, index: number) => {
    if (pendingOverflowCloseIds.has(id)) return;
    focusAfterCloseRef.current = { id, index };
    setPendingOverflowCloseIds((current) => {
      const next = new Set(current);
      next.add(id);
      return next;
    });
    const close = async () => {
      try {
        await onClose(id);
      } catch (error) {
        console.error("Failed to close hidden tab", error);
      } finally {
        setPendingOverflowCloseIds((current) => {
          const next = new Set(current);
          next.delete(id);
          return next;
        });
      }
    };
    overflowCloseQueueRef.current = overflowCloseQueueRef.current.then(
      close,
      close,
    );
  };
  const closeOverflowTabs = (ids: string[]) => {
    ids.forEach((id) => {
      const index = overflow.findIndex((tab) => tab.id === id);
      if (index >= 0) queueOverflowClose(id, index);
    });
  };
  const hideOverflowPreview = (id?: string) => {
    if (id && previewIntentRef.current !== id) return;
    if (previewTimerRef.current !== null) {
      window.clearTimeout(previewTimerRef.current);
      previewTimerRef.current = null;
    }
    previewRequestRef.current += 1;
    previewIntentRef.current = null;
    setPreviewTargetId(null);
    setOverflowPreview(undefined);
  };
  const showOverflowPreview = (id: string, immediate: boolean) => {
    if (isMobile || previewIntentRef.current === id) return;
    hideOverflowPreview();
    previewIntentRef.current = id;
    const request = () => {
      previewTimerRef.current = null;
      if (previewIntentRef.current !== id) return;
      const requestId = ++previewRequestRef.current;
      setPreviewTargetId(id);
      setOverflowPreview(undefined);
      if (!onPreviewRequest) {
        setOverflowPreview(null);
        return;
      }
      void onPreviewRequest(id)
        .then((preview) => {
          if (
            previewRequestRef.current === requestId &&
            previewIntentRef.current === id
          ) {
            setOverflowPreview(preview);
          }
        })
        .catch(() => {
          if (previewRequestRef.current === requestId) {
            setOverflowPreview(null);
          }
        });
    };
    if (immediate) request();
    else previewTimerRef.current = window.setTimeout(request, 300);
  };

  const tabDomId = (tab: TabStripItem) => `${tabIdPrefix}-tab-${tab.id}`;

  return (
    <div
      ref={rootRef}
      className="shioriPrintHide"
      data-mobile-tab-strip={isMobile ? "" : undefined}
      style={{
        height: HEADER_BAND_HEIGHT,
        flex: "0 0 auto",
        display: "flex",
        alignItems: "flex-end",
        padding: isMobile
          ? "4px calc(8px + var(--shiori-safe-right, 0px)) 0 0"
          : `5px 12px 0 ${12 - TAB_FOOT}px`,
        boxShadow: `inset 0 -1px 0 ${T.rule}`,
        background: T.cream,
        overflowY: "hidden",
        userSelect: "none",
        WebkitUserSelect: "none",
        position: "relative",
      }}
    >
      <style>{STRIP_CSS}</style>
      {/* Overflow controls, menu, and dnd-kit's live announcements stay outside
          role="tablist", which owns only the tab buttons via aria-owns so close
          buttons remain independently operable siblings without violating ARIA
          required-children or nested-interactive rules. */}
      <div
        ref={stripRef}
        style={{
          minWidth: 0,
          flex: "1 1 auto",
          height: "100%",
          display: "flex",
          alignItems: "flex-end",
        }}
      >
        {overflow.length > 0 ? (
          <button
            ref={overflowButtonRef}
            type="button"
            className="shioriTabOverflowTrigger"
            onClick={(event) => {
              event.stopPropagation();
              if (overflowOpen) {
                hideOverflowPreview();
                setOverflowMenuAt(null);
                return;
              }
              hideOverflowPreview();
              const rect = event.currentTarget.getBoundingClientRect();
              setOverflowMenuAt({
                x: Math.max(8, Math.min(rect.left, window.innerWidth - 328)),
                y: rect.bottom + 4,
              });
            }}
            onPointerDown={(event) => event.stopPropagation()}
            title={t("tabs.overflowTitle", { count: overflow.length })}
            aria-label={t("tabs.overflowTitle", { count: overflow.length })}
            aria-haspopup="menu"
            aria-expanded={overflowOpen}
            style={{
              height: TAB_HEIGHT,
              flex: "0 0 auto",
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
              padding: "0 9px",
              marginBottom: -1,
              border: "none",
              borderRadius: "7px 7px 0 0",
              background: overflowOpen ? T.hoverTint : "transparent",
              color: T.dim,
              font: `600 11px/1 ${T.mono}`,
              cursor: "pointer",
            }}
          >
            ⋯ +{overflow.length}
          </button>
        ) : null}
        {overflowMenuAt && overflow.length > 0 ? (
          <TabStripOverflowMenu
            overflow={overflow}
            overflowMenuAt={overflowMenuAt}
            overflowMenuRef={overflowMenuRef}
            pendingOverflowCloseIds={pendingOverflowCloseIds}
            previewTargetId={previewTargetId}
            overflowPreview={overflowPreview}
            isMobile={isMobile}
            onOverflowMenuKeyDown={onOverflowMenuKeyDown}
            onSelectTab={(id) => {
              hideOverflowPreview();
              setOverflowMenuAt(null);
              onSelect(id);
            }}
            onCloseTab={queueOverflowClose}
            onCloseAll={() => {
              if (pendingOverflowCloseIds.size === 0) {
                closeOverflowTabs(overflow.map((tab) => tab.id));
              }
            }}
            onShowPreview={showOverflowPreview}
            onHidePreview={hideOverflowPreview}
          />
        ) : null}
        <div
          role="tablist"
          aria-label={t("tabs.label")}
          aria-owns={visible.map(tabDomId).join(" ")}
          style={VISUALLY_HIDDEN_TABLIST}
        />
        <DndContext
          sensors={sensors}
          modifiers={[({ transform, draggingNodeRect, containerNodeRect }) => ({
            ...transform,
            y: 0,
            x: draggingNodeRect && containerNodeRect
              ? Math.min(
                  containerNodeRect.right - draggingNodeRect.right,
                  Math.max(containerNodeRect.left - draggingNodeRect.left, transform.x),
                )
              : transform.x,
          })]}
          collisionDetection={closestCenter}
          onDragEnd={onDragEnd}
        >
          <div
            className="shioriTabStrip"
            onFocusCapture={(event) => {
              focusedTab.current = event.target;
            }}
            data-mobile-tab-scrollport={isMobile ? "" : undefined}
            style={{
              minWidth: 0,
              flex: "1 1 auto",
              height: "100%",
              display: "flex",
              alignItems: "flex-end",
              gap: TAB_GAP,
              paddingLeft: isMobile
                ? "calc(8px + var(--shiori-safe-left, 0px))"
                : TAB_FOOT,
              paddingRight: TAB_FOOT,
              overflowX: isMobile ? "auto" : "hidden",
              overflowY: "hidden",
              overscrollBehaviorX: isMobile ? "contain" : undefined,
              touchAction: isMobile ? "pan-x" : undefined,
              WebkitOverflowScrolling: isMobile ? "touch" : undefined,
            }}
          >
            <SortableContext
              items={visible.map((tab) => tab.id)}
              strategy={horizontalListSortingStrategy}
            >
              {visible.map((tab) => (
                <SortableTab
                  key={tab.id}
                  tab={tab}
                  tabDomId={tabDomId(tab)}
                  active={tab.id === activeTabId}
                  focusable={tab.id === focusableTabId}
                  isMobile={isMobile}
                  onSelect={onSelect}
                  onArrow={(offset) => selectByOffset(tab.id, offset)}
                  onJumpEdge={selectEdge}
                  onClose={onClose}
                  registerRef={(node) => {
                    if (node) tabRefs.current.set(tab.id, node);
                    else tabRefs.current.delete(tab.id);
                  }}
                  closeNamedLabel={t("tabs.closeNamed", { title: tab.title })}
                  dirtyLabel={t("exportStatus.needsExport")}
                />
              ))}
            </SortableContext>
          </div>
        </DndContext>
      </div>
      <button
        ref={newButtonRef}
        type="button"
        className="shioriTabNew"
        onClick={onNew}
        title={t("tabs.new")}
        aria-label={t("tabs.new")}
        style={{
          width: isMobile ? 34 : 28,
          height: isMobile ? 34 : 28,
          flex: "0 0 auto",
          alignSelf: "center",
          marginLeft: TAB_GAP,
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          border: "none",
          borderRadius: 6,
          background: "transparent",
          color: T.dim,
          cursor: "pointer",
          padding: 0,
        }}
      >
        <Ic.plus aria-hidden="true" />
      </button>
    </div>
  );
}

export const TabStrip = memo(TabStripComponent);
