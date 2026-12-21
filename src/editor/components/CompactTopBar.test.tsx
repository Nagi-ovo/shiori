import "../../test/setupDom";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import i18n from "../../i18n";
import { useEditorStore } from "../store/store";
import { TopBar } from "./TopBar";

const originalMatchMedia = window.matchMedia;
const originalObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
let previousEditor = useEditorStore.getState();

// The DOM harness provides no layout. Report the available content width,
// after the shell's padding, safe areas and native buttons have taken space.
let width = 304;
const measurements = new Set<() => void>();

class BarObserver implements ResizeObserver {
  private readonly callback: ResizeObserverCallback;
  private readonly targets = new Set<Element>();

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
  }

  private readonly measure = () => {
    const entries = Array.from(this.targets, (target) => ({
      target,
      contentRect: new window.DOMRectReadOnly(0, 0, width, 48),
      contentBoxSize: [],
      borderBoxSize: [],
      devicePixelContentBoxSize: [],
    }));
    this.callback(entries, this);
  };

  observe(target: Element) {
    this.targets.add(target);
    measurements.add(this.measure);
    this.measure();
  }

  unobserve(target: Element) {
    this.targets.delete(target);
  }

  disconnect() {
    measurements.delete(this.measure);
    this.targets.clear();
  }
}

function resize(contentWidth: number) {
  act(() => {
    width = contentWidth;
    for (const measure of measurements) measure();
  });
}

beforeAll(async () => {
  await i18n.changeLanguage("en");
});

beforeEach(() => {
  width = 304;
  window.matchMedia = (query) => ({
    ...originalMatchMedia.call(window, query),
    matches: query.includes("max-width"),
  });
  globalThis.ResizeObserver = BarObserver;
  previousEditor = useEditorStore.getState();
  useEditorStore.setState({ annotationMode: false, undoStack: [], redoStack: [] });
});

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  measurements.clear();
  window.matchMedia = originalMatchMedia;
  if (originalObserver) {
    Object.defineProperty(globalThis, "ResizeObserver", originalObserver);
  } else {
    Reflect.deleteProperty(globalThis, "ResizeObserver");
  }
  const { annotationMode, undoStack, redoStack } = previousEditor;
  useEditorStore.setState({ annotationMode, undoStack, redoStack });
});

const noop = () => undefined;
const base = {
  fileName: "annual-report.pdf",
  meta: "10 pages",
  onOpen: noop,
  onOpenSettings: noop,
  onOpenShortcuts: noop,
  onFind: noop,
  onToggleThumbs: noop,
  onToggleOutline: noop,
  onOpenExport: noop,
  onGoHome: noop,
  navigatorOpen: false,
};

function checkFocus(control: HTMLElement) {
  expect(document.activeElement === control).toBe(true);
}

test("a 320 px phone keeps six reachable actions and puts the rest in More", () => {
  const view = render(
    <TopBar {...base} exportNeedsAttention exportStatusLabel="Export PDF · Changes" />,
  );
  const buttons = view.getAllByRole("button");
  // Six controls plus the filename. No second copy of a hidden action.
  expect(buttons).toHaveLength(7);
  for (const name of [/home/i, /Thumbnails/, /Open document/, /^Find/, /More tools/, /Export PDF · Changes/]) {
    expect(view.getByRole("button", { name })).toBeTruthy();
  }
  const trigger = view.getByRole("button", { name: "More tools" });
  fireEvent.click(trigger);
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  expect(view.getAllByRole("menuitem")).toHaveLength(4);
  for (const name of [/Outline/, /Fit width/, /Reader mode/, /Settings/]) {
    expect(view.getByRole("menuitem", { name })).toBeTruthy();
  }
});

test("menu arrows, Home, End, Escape and selection keep the trigger usable", () => {
  const calls: string[] = [];
  const view = render(<TopBar {...base} onOpenSettings={() => {
    calls.push(document.activeElement?.getAttribute("aria-label") ?? "");
  }} />);
  const more = view.getByRole("button", { name: "More tools" });
  more.focus();
  const press = (key: string) => fireEvent.keyDown(document.activeElement ?? document.body, { key });
  press("ArrowDown");
  const outline = view.getByRole("menuitem", { name: /Outline/ });
  const settings = view.getByRole("menuitem", { name: "Settings" });
  checkFocus(outline);
  press("ArrowUp");
  checkFocus(settings);
  press("ArrowDown");
  checkFocus(outline);
  press("End");
  checkFocus(settings);
  press("Home");
  checkFocus(outline);
  press("Escape");
  checkFocus(more);
  expect(view.queryByRole("menu")).toBeNull();
  press("ArrowUp");
  const current = view.getByRole("menuitem", { name: "Settings" });
  checkFocus(current);
  fireEvent.click(current);
  expect(calls).toEqual(["More tools"]);
  expect(view.queryByRole("menu")).toBeNull();
});

test("editing keeps history together and preserves the opener and page tools", () => {
  const view = render(<TopBar {...base} />);
  view.getByRole("button", { name: /Thumbnails/ }).focus();
  act(() => useEditorStore.setState({ annotationMode: true }));
  const more = view.getByRole("button", { name: "More tools" });
  checkFocus(more);
  for (const name of [/^Undo/, /^Redo/]) {
    expect(view.getByRole("button", { name }).matches(":disabled")).toBe(true);
  }
  fireEvent.click(more);
  for (const name of [/Thumbnails/, /Open document/, /Reader mode/]) {
    expect(view.getByRole("menuitem", { name })).toBeTruthy();
  }
  resize(220);
  expect(view.queryByRole("menu")).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "More tools" }));
  for (const name of [/^Undo/, /^Redo/]) {
    expect(view.getByRole("menuitem", { name }).getAttribute("aria-disabled")).toBe("true");
  }
});

test("resize promotes view controls and moves focus with the active command", () => {
  const view = render(<TopBar {...base} />);
  fireEvent.click(view.getByRole("button", { name: "More tools" }));
  view.getByRole("menuitem", { name: /Reader mode/ }).focus();
  resize(374);
  expect(view.queryByRole("menu")).toBeNull();
  checkFocus(view.getByRole("button", { name: /Reader mode/ }));
  expect(view.getByRole("button", { name: /Fit width/ })).toBeTruthy();
  resize(304);
  const more = view.getByRole("button", { name: "More tools" });
  checkFocus(more);
  fireEvent.click(more);
  view.getByRole("menuitem", { name: "Settings" }).focus();
  resize(414);
  checkFocus(view.getByRole("button", { name: "Settings" }));
  expect(view.queryByRole("menu")).toBeNull();
  expect(view.getAllByRole("button")).toHaveLength(10);
});

test("caption space can leave just Home and More without losing an action", () => {
  width = 112;
  const view = render(<TopBar {...base} />);
  expect(view.getAllByRole("button")).toHaveLength(3);
  expect(view.getByRole("button", { name: /home/i })).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "More tools" }));
  expect(view.getAllByRole("menuitem")).toHaveLength(8);
  expect(view.getByRole("menuitem", { name: /Export PDF/ })).toBeTruthy();
  expect(view.getByRole("menuitem", { name: /^Find/ })).toBeTruthy();
});

test("a tab strip supplies Open and leaves extra room for the document tools", () => {
  const view = render(<TopBar {...base} tabCount={2} onOpen={undefined} />);
  expect(view.getAllByRole("button")).toHaveLength(6);
  expect(view.getByRole("button", { name: /Fit width/ })).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "More tools" }));
  expect(view.getAllByRole("menuitem")).toHaveLength(3);
});

test("formats without PDF controls can fit without a menu and keep export status", () => {
  const view = render(
    <TopBar
      {...base}
      documentKind="markdown"
      onFind={undefined}
      onToggleThumbs={undefined}
      onOpenExport={undefined}
    />,
  );
  expect(view.getAllByRole("button")).toHaveLength(6);
  expect(view.getByRole("button", { name: /Thumbnails/ }).matches(":disabled")).toBe(true);
  expect(view.getByRole("button", { name: /Export PDF/ }).matches(":disabled")).toBe(true);
  fireEvent.click(view.getByRole("button", { name: "Settings" }));
});

test("a resize can change capacity without taking focus from the document", () => {
  const view = render(
    <>
      <TopBar {...base} />
      <input aria-label="Comment" />
    </>,
  );
  const field = view.getByRole("textbox", { name: "Comment" });
  field.focus();
  for (const available of [414, 280, 279, 220, 112, 88, 60, 304]) {
    resize(available);
    checkFocus(field);
    const more = view.queryByRole("button", { name: "More tools" });
    const count = view.getAllByRole("button").length - 1;
    expect(count * 44).toBeLessThanOrEqual(available);
    if (available === 414) {
      expect(more).toBeNull();
      expect(count).toBe(9);
      continue;
    }
    expect(more).toBeTruthy();
    if (more) {
      fireEvent.click(more);
      expect(count - 1 + view.getAllByRole("menuitem").length).toBe(9);
      fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
      field.focus();
    }
  }
});

test("an overflow action fires once and returns to its trigger", () => {
  const calls: string[] = [];
  const view = render(<TopBar {...base} onToggleOutline={() => calls.push("Outline")} />);
  fireEvent.click(view.getByRole("button", { name: "More tools" }));
  fireEvent.click(view.getByRole("menuitem", { name: "Outline" }));
  expect(calls).toEqual(["Outline"]);
  checkFocus(view.getByRole("button", { name: "More tools" }));
  expect(view.queryByRole("menu")).toBeNull();
});

test("compact single-tab window at 639 px exposes an inline Close tab control while Home leaves the tab open", () => {
  const calls: string[] = [];
  width = 623;
  const view = render(
    <TopBar
      {...base}
      tabCount={1}
      onGoHome={() => calls.push("home")}
      onCloseTab={() => calls.push("close")}
    />,
  );
  const close = view.getByRole("button", { name: "Close “annual-report.pdf”" });
  expect(close.style.width).toBe("44px");
  fireEvent.click(view.getByRole("button", { name: /Back to home/i }));
  fireEvent.click(close);
  expect(calls).toEqual(["home", "close"]);

  // At 320 px narrow phone width, the single-tab Close action stays reachable in More.
  resize(304);
  expect(view.queryByRole("button", { name: "Close “annual-report.pdf”" })).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "More tools" }));
  fireEvent.click(view.getByRole("menuitem", { name: "Close “annual-report.pdf”" }));
  expect(calls).toEqual(["home", "close", "close"]);
});
