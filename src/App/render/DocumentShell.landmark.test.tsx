import "../../test/setupDom";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import i18n from "../../i18n";
import { DocumentShell, MAIN_LANDMARK_ID } from "./DocumentShell";

const originalMatchMedia = window.matchMedia;
const originalObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");

function renderShell(overrides: Partial<Parameters<typeof DocumentShell>[0]> = {}) {
  return render(
    <DocumentShell
      documentKind="pdf"
      title="annual-report.pdf"
      meta="PDF · 1.2 MB"
      navigatorOpen={false}
      onHome={() => {}}
      onOpenSettings={() => {}}
      onOpenShortcuts={() => {}}
      workspaceSwitcher={null}
      navigator={null}
      tabStrip={<div data-testid="tab-strip">tabs</div>}
      tabCount={1}
      viewport={<div data-testid="viewport">page</div>}
      railDoc={null}
      showRail={false}
      onCloseRail={() => {}}
      {...overrides}
    />,
  );
}

describe("DocumentShell landmarks", () => {
  beforeAll(async () => {
    await i18n.changeLanguage("en");
  });

  afterEach(() => {
    cleanup();
    document.body.replaceChildren();
    window.matchMedia = originalMatchMedia;
    if (originalObserver) {
      Object.defineProperty(globalThis, "ResizeObserver", originalObserver);
    } else {
      Reflect.deleteProperty(globalThis, "ResizeObserver");
    }
  });

  // The app was an untagged div tree: no <main>, no skip link. Every visit
  // meant tabbing through the top bar, navigator, tab strip and toolbar to
  // reach the document.
  test("the document sits in a named main landmark", () => {
    const view = renderShell();
    const main = view.container.querySelector("main");
    expect(main).toBeTruthy();
    expect(main!.id).toBe(MAIN_LANDMARK_ID);
    expect(main!.getAttribute("aria-label")).toBeTruthy();
    // The viewport must be inside it, not merely adjacent.
    expect(main!.querySelector('[data-testid="viewport"]')).toBeTruthy();
  });

  test("a skip link is the first focusable element and targets that landmark", () => {
    const view = renderShell();
    const focusable = view.container.querySelector(
      'a[href], button, input, [tabindex]:not([tabindex="-1"])',
    );
    expect(focusable?.tagName).toBe("A");
    expect(focusable?.getAttribute("href")).toBe(`#${MAIN_LANDMARK_ID}`);
    expect(focusable?.textContent?.trim()).toBeTruthy();
  });

  // Focus has to be able to land on the target, or the link moves the
  // viewport without moving the keyboard.
  test("the landmark can receive programmatic focus", () => {
    const view = renderShell();
    const main = view.container.querySelector("main")!;
    expect(main.getAttribute("tabindex")).toBe("-1");
  });

  test("compact 639 px single-tab shell exposes Close tab in TopBar and hands off to TabStrip with two tabs", () => {
    window.matchMedia = (query) => ({
      ...originalMatchMedia.call(window, query),
      matches: query.includes("max-width"),
    });
    globalThis.ResizeObserver = class {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(target: Element) {
        this.callback(
          [{
            target, contentRect: new window.DOMRectReadOnly(0, 0, 623, 48),
            contentBoxSize: [], borderBoxSize: [], devicePixelContentBoxSize: [],
          }],
          this,
        );
      }
      unobserve() {}
      disconnect() {}
    };

    let closed = 0;
    const single = renderShell({ tabCount: 1, onCloseTab: () => { closed += 1; } });
    expect(single.queryByTestId("tab-strip")).toBeNull();
    fireEvent.click(single.getByRole("button", { name: "Close “annual-report.pdf”" }));
    expect(closed).toBe(1);
    single.unmount();

    const multi = renderShell({ tabCount: 2, onCloseTab: () => { closed += 1; } });
    expect(multi.getByTestId("tab-strip")).toBeTruthy();
    expect(multi.queryByRole("button", { name: "Close “annual-report.pdf”" })).toBeNull();
  });
});
