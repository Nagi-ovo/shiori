import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { ShioriTile } from "../../brand/Mark";
import { IS_TABLET } from "../../platform";
import { k } from "../../platform/keys";
import { useEditorStore } from "../store/store";
import { COMPACT_TARGET, compactTools, type CompactTool } from "./compactTools";
import { Ic } from "./icons";
import { useReaderModeToggle } from "./readerModeFocus";
import type { TopBarProps } from "./TopBar";
import { restoreToolbarFocus } from "./toolbarFocus";
import { useEscapeClose } from "./useEscapeClose";
import "./CompactTopBar.css";

type Props = {
  actions: TopBarProps;
  inlineTitle: ReactNode;
};

export function CompactTopBar(props: Props) {
  return (props.actions.documentKind ?? "pdf") === "pdf" ? (
    <PdfTools {...props} />
  ) : (
    <DocumentTools {...props} pdfTools={[]} />
  );
}

// Keep PDF subscriptions out of the shared shell and other document formats.
function PdfTools(props: Props) {
  const { t } = useTranslation();
  const undo = useEditorStore((s) => s.undo);
  const redo = useEditorStore((s) => s.redo);
  const canUndo = useEditorStore((s) => s.undoStack.length > 0);
  const canRedo = useEditorStore((s) => s.redoStack.length > 0);
  const editing = useEditorStore((s) => s.annotationMode);
  const setFitMode = useEditorStore((s) => s.setFitMode);
  const toggleReader = useReaderModeToggle();
  const tools: CompactTool[] = [];
  if (editing || IS_TABLET) {
    tools.push(
      { kind: "undo", label: k(t("tooltips.undo")), icon: <Ic.undo />, run: canUndo ? undo : undefined },
      { kind: "redo", label: k(t("tooltips.redo")), icon: <Ic.redo />, run: canRedo ? redo : undefined },
    );
  }
  if (props.actions.onToggleOutline) {
    tools.push({
      kind: "outline",
      label: t("nav.outline"),
      icon: <Ic.outline />,
      run: props.actions.onToggleOutline,
    });
  }
  tools.push(
    { kind: "fit", label: t("tooltips.fitWidth"), icon: <Ic.fit />, run: () => setFitMode("width") },
    { kind: "reader", label: t("nav.readerModeShort"), icon: <Ic.reader />, run: toggleReader },
  );
  return <DocumentTools {...props} pdfTools={tools} />;
}

function DocumentTools({
  actions,
  inlineTitle,
  pdfTools,
}: Props & { pdfTools: CompactTool[] }) {
  const { t } = useTranslation();
  const tools: CompactTool[] = [
    {
      kind: "home",
      label: t("nav.home"),
      icon: <ShioriTile size={24} radius={0.22} title={t("app.brand")} />,
      run: actions.onGoHome,
    },
    {
      kind: "thumbs",
      label: t("nav.thumbnails"),
      expanded: actions.navigatorOpen,
      icon: actions.navigatorOpen ? <Ic.navigatorClose /> : <Ic.navigatorOpen />,
      run: actions.onToggleThumbs,
    },
  ];
  if (actions.onOpen) {
    tools.push({ kind: "open", label: t("tabs.new"), icon: <Ic.plus />, run: actions.onOpen });
  }
  if (IS_TABLET && actions.onToggleBrowser) {
    tools.push({
      kind: "browser",
      label: t("nav.browser"),
      icon: <Ic.globe />,
      run: actions.onToggleBrowser,
    });
  }
  tools.push(...pdfTools);
  if (actions.onFind) {
    tools.push({ kind: "find", label: k(t("tooltips.find")), icon: <Ic.search />, run: actions.onFind });
  }
  tools.push({ kind: "settings", label: t("nav.settings"), icon: <Ic.settings />, run: actions.onOpenSettings });
  if (actions.onCloseTab) {
    tools.push({
      kind: "close",
      label: actions.fileName
        ? t("tabs.closeNamed", { title: actions.fileName })
        : t("tabs.close"),
      icon: <Ic.x />,
      run: actions.onCloseTab,
    });
  }
  tools.push({
    kind: "export",
    label: actions.exportStatusLabel ?? t("nav.exportPdf"),
    icon: <Ic.download />,
    dirty: actions.exportNeedsAttention ?? false,
    run: actions.onOpenExport,
  });
  return <ActionRow tools={tools} inlineTitle={inlineTitle} />;
}

type TrackButton = (button: HTMLButtonElement | null) => (() => void) | undefined;

function ActionRow({ tools, inlineTitle }: { tools: CompactTool[]; inlineTitle: ReactNode }) {
  const { t } = useTranslation();
  const row = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const node = row.current;
    if (!node) return;
    const measure = () => setWidth(node.getBoundingClientRect().width);
    measure();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(entry.contentRect.width);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const { inline, menu } = compactTools({ tools, width, hasTitle: inlineTitle !== null });

  // A resize or mode switch can move the focused action into or out of More.
  // React detaches refs before removing the buttons, while focus is still known.
  const lost = useRef<HTMLButtonElement | null>(null);
  const track: TrackButton = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return;
    return () => {
      if (button === document.activeElement) lost.current = button;
    };
  }, []);
  useLayoutEffect(() => {
    const previous = lost.current;
    lost.current = null;
    restoreToolbarFocus({ row: row.current, previous });
  });

  const button = (tool: CompactTool) => (
    <button
      key={tool.kind}
      ref={track}
      data-tool={tool.kind}
      type="button"
      className="shioriBarAction"
      style={{ width: COMPACT_TARGET }}
      aria-label={tool.label}
      aria-expanded={tool.kind === "thumbs" ? tool.expanded : undefined}
      title={tool.label}
      disabled={!tool.run}
      onClick={(event) => tool.run?.(event.currentTarget)}
    >
      <span>
        {tool.icon}
        {tool.kind === "export" && tool.dirty ? <ExportMark /> : null}
      </span>
    </button>
  );
  return (
    <div
      ref={row}
      role="group"
      aria-label={t("nav.documentTools")}
      data-compact-measured={width > 0 ? "" : undefined}
      data-tauri-drag-region
      className="shioriCompactBar"
    >
      {inline.filter((tool) => !["find", "settings", "close", "export"].includes(tool.kind)).map(button)}
      <div className="shioriCompactTitle" data-tauri-drag-region>
        {inlineTitle}
      </div>
      {inline.filter((tool) => tool.kind === "find" || tool.kind === "settings" || tool.kind === "close").map(button)}
      {menu.length > 0 ? (
        <MoreTools key={menu.map((tool) => tool.kind).join(" ")} menu={menu} track={track} />
      ) : null}
      {inline.filter((tool) => tool.kind === "export").map(button)}
    </div>
  );
}

function ExportMark() {
  return <span className="shioriBarMark" aria-hidden />;
}

function MoreTools({ menu, track }: { menu: CompactTool[]; track: TrackButton }) {
  const { t } = useTranslation();
  const id = useId();
  const trigger = useRef<HTMLButtonElement | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const [entry, setEntry] = useState<"first" | "last" | null>(null);
  const open = entry !== null;
  const close = useCallback(() => {
    // The next dialog needs a stable element to restore focus to.
    trigger.current?.focus({ preventScroll: true });
    setEntry(null);
  }, []);
  useEscapeClose(open, close);

  useLayoutEffect(() => {
    if (!entry || !list.current) return;
    const items = list.current.querySelectorAll("button");
    items[entry === "first" ? 0 : items.length - 1]?.focus();
  }, [entry]);

  useEffect(() => {
    if (!open) return;
    const leave = (event: FocusEvent) => {
      if (event.target instanceof window.Node && !list.current?.contains(event.target)
        && event.target !== trigger.current) setEntry(null);
    };
    const shortcut = (event: globalThis.KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey || event.altKey) && event.key.length === 1) {
        close();
      }
    };
    window.addEventListener("focusin", leave);
    window.addEventListener("keydown", shortcut, true);
    return () => {
      window.removeEventListener("focusin", leave);
      window.removeEventListener("keydown", shortcut, true);
    };
  }, [close, open]);

  const navigate = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Tab") {
      // Resume the browser's normal tab order from the trigger in either direction.
      close();
      return;
    }
    const items = Array.from(event.currentTarget.querySelectorAll("button"));
    const index = items.findIndex((item) => item === document.activeElement);
    let next: number;
    switch (event.key) {
      case "ArrowUp":
        next = (index + items.length - 1) % items.length;
        break;
      case "ArrowDown":
        next = (index + 1) % items.length;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = items.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
    items[next]?.focus();
  };

  return (
    <>
      <button
        type="button"
        ref={(node) => {
          trigger.current = node;
          return track(node);
        }}
        data-tool="more"
        className="shioriBarAction"
        style={{ width: COMPACT_TARGET }}
        title={t("nav.moreTools")}
        aria-label={t("nav.moreTools")}
        aria-haspopup="menu"
        aria-controls={open ? id : undefined}
        aria-expanded={open}
        onClick={() => setEntry(open ? null : "first")}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          event.preventDefault();
          event.stopPropagation();
          setEntry(event.key === "ArrowUp" ? "last" : "first");
        }}
      >
        <span><Ic.ellipsis /></span>
      </button>
      {open ? (
        <>
          <div
            className="shioriBarDismiss"
            aria-hidden
            onPointerDown={(event) => event.preventDefault()}
            onClick={close}
          />
          <div
            ref={list}
            id={id}
            className="shioriBarMenu"
            role="menu"
            aria-label={t("nav.moreTools")}
            onKeyDown={navigate}
          >
            {menu.map((tool) => (
              <button
                key={tool.kind}
                ref={track}
                data-tool={tool.kind}
                type="button"
                role="menuitem"
                tabIndex={-1}
                aria-disabled={!tool.run}
                onClick={() => {
                  if (!tool.run) return;
                  close();
                  tool.run(trigger.current);
                }}
              >
                {tool.icon}
                {tool.label}
                {tool.kind === "export" && tool.dirty ? <ExportMark /> : null}
              </button>
            ))}
          </div>
        </>
      ) : null}
    </>
  );
}
