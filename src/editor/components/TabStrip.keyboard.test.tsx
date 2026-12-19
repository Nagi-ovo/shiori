import "../../test/setupDom";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { useState } from "react";
import i18n from "../../i18n";
import { TabStrip, type TabStripItem } from "./TabStrip";

const TABS: TabStripItem[] = [
  { id: "a", title: "annual-report.pdf", kind: "pdf" },
  { id: "b", title: "contract.pdf", kind: "pdf" },
  { id: "c", title: "paper.pdf", kind: "pdf" },
];

// TabStrip sizes itself from a ResizeObserver, which happy-dom does not have.
// Same accommodation menuEscape.test.tsx makes for the same component.
function stubResizeObserver(): () => void {
  const real = (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe(target: Element) {
      this.callback(
        [{ target, contentRect: { width: 900, height: 40 } } as ResizeObserverEntry],
        this as unknown as ResizeObserver,
      );
    }
    unobserve() {}
    disconnect() {}
  };
  return () => {
    if (real === undefined) {
      delete (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
    } else {
      (globalThis as { ResizeObserver?: unknown }).ResizeObserver = real;
    }
  };
}

// Once a drag activates, dnd-kit swallows every click at the document
// (capture-phase stopPropagation) so the drop's own click selects nothing,
// and on drop it removes that listener only 50 ms later. The document is
// shared by every file in the run, so a file that starts right after the drag
// test loses its clicks too: ToastHost's Close button did nothing in CI.
// Wait until a click reaches the page again before handing the document on.
async function documentTakesClicksAgain(): Promise<void> {
  const probe = document.createElement("button");
  let reached = false;
  probe.addEventListener("click", () => {
    reached = true;
  });
  document.body.append(probe);
  try {
    await waitFor(() => {
      fireEvent.click(probe);
      expect(reached).toBe(true);
    });
  } finally {
    probe.remove();
  }
}

function renderStrip(items: TabStripItem[] = TABS) {
  const selected: string[] = [];
  const closed: string[] = [];
  const view = render(
    <TabStrip
      tabs={items}
      activeTabId="a"
      onSelect={(id) => selected.push(id)}
      onClose={(id) => { closed.push(id); }}
      onReorder={() => {}}
      onNew={() => {}}
    />,
  );
  const tabs = Array.from(
    view.container.querySelectorAll<HTMLElement>('[role="tab"]'),
  );
  return { selected, closed, view, tabs };
}

describe("TabStrip keyboard contract", () => {
  beforeAll(async () => {
    await i18n.changeLanguage("en");
  });

  let restoreResizeObserver: () => void = () => {};
  beforeEach(() => {
    restoreResizeObserver = stubResizeObserver();
  });

  afterEach(async () => {
    cleanup();
    document.body.replaceChildren();
    restoreResizeObserver();
    await documentTakesClicksAgain();
  });

  test("keeps tabs and Close buttons independently operable with clean ARIA ownership", () => {
    const dirtyTabs: TabStripItem[] = [
      { ...TABS[0]!, dirty: true },
      ...TABS.slice(1),
    ];
    const { selected, closed, view, tabs } = renderStrip(dirtyTabs);
    const tablist = view.getByRole("tablist", { name: "Open documents" });
    const ownedIds = (tablist.getAttribute("aria-owns") ?? "").split(" ").filter(Boolean);
    expect(tabs[1]?.hasAttribute("aria-controls")).toBe(false);
    expect(ownedIds).toEqual(tabs.map((tab) => tab.id));

    // No live status region or button lives inside role="tablist".
    expect(tablist.querySelector('[role="status"]')).toBeNull();
    expect(tablist.querySelector("button")).toBeNull();

    // No focusable interactive control is nested inside any role="tab".
    for (const tab of tabs) {
      expect(tab.querySelector("button, a, input, [tabindex]")).toBeNull();
    }

    // Active tab exposes an independent >=24px Close button even while dirty.
    const closeBtn = view.getByRole("button", { name: "Close “annual-report.pdf”" });
    expect(closeBtn.closest('[role="tab"]')).toBeNull();
    expect(Number.parseInt(closeBtn.style.width, 10)).toBeGreaterThanOrEqual(24);
    expect(Number.parseInt(closeBtn.style.height, 10)).toBeGreaterThanOrEqual(24);

    fireEvent.click(closeBtn);
    expect(closed).toEqual(["a"]);
    expect(selected).toEqual([]);
  });

  test("Enter activates the tab", () => {
    const { selected, tabs } = renderStrip();
    fireEvent.keyDown(tabs[1]!, { key: "Enter" });
    expect(selected).toEqual(["b"]);
  });

  test("mouse dragging keeps the tab level with the strip", async () => {
    const { tabs } = renderStrip();
    const slot = tabs[1]!.closest<HTMLElement>(".shioriTab")!;
    fireEvent.mouseDown(tabs[1]!, { button: 0, clientX: 100, clientY: 20 });
    fireEvent.mouseMove(document, { clientX: 105, clientY: 20 });
    fireEvent.mouseMove(document, { clientX: 1000, clientY: 560 });
    await waitFor(() =>
      expect(slot.style.transform).toContain(", 0px, 0)"),
    );
    fireEvent.mouseUp(document);
  });

  // The defect: dnd-kit spreads aria-roledescription="draggable" plus an
  // aria-describedby saying "press the space bar to pick up". Space was being
  // consumed as tab activation, so a screen-reader user did as instructed and
  // the strip never moved. Space now belongs to the drag sensor.
  test("Space is left to the drag sensor rather than activating the tab", () => {
    const { selected, tabs } = renderStrip();
    fireEvent.keyDown(tabs[1]!, { key: " " });
    expect(selected).toEqual([]);
  });

  test("arrows, Home, and End walk the strip, selecting as they go", () => {
    const { selected, tabs } = renderStrip();
    fireEvent.keyDown(tabs[0]!, { key: "ArrowRight" });
    fireEvent.keyDown(tabs[0]!, { key: "End" });
    fireEvent.keyDown(tabs[2]!, { key: "Home" });
    expect(selected).toEqual(["b", "c", "a"]);
  });

  test("Delete closes the focused tab without leaking to window and hands off focus", async () => {
    function Controlled() {
      const [tabs, setTabs] = useState(TABS);
      const [active, setActive] = useState<string | null>("b");
      return (
        <TabStrip
          tabs={tabs}
          activeTabId={active}
          onSelect={setActive}
          onClose={(id) => {
            setTabs((current) => {
              const next = current.filter((item) => item.id !== id);
              if (active === id) setActive(next[1]?.id ?? next[0]?.id ?? null);
              return next;
            });
          }}
          onReorder={() => {}}
          onNew={() => {}}
        />
      );
    }

    const view = render(<Controlled />);
    const leaked: string[] = [];
    const onWindowKey = (e: KeyboardEvent) => leaked.push(e.key);
    window.addEventListener("keydown", onWindowKey);
    try {
      const middle = view.getByRole("tab", { name: "contract.pdf" });
      middle.focus();
      act(() => {
        fireEvent.keyDown(middle, { key: "Delete" });
      });
      expect(leaked).toEqual([]);
      expect(view.queryByRole("tab", { name: "contract.pdf" })).toBeNull();
      const nextTab = view.getByRole("tab", { name: "paper.pdf" });
      expect(document.activeElement === nextTab).toBe(true);

      // Closing via the independent Close button also hands focus to the remaining tab.
      const closePaper = view.getByRole("button", { name: "Close “paper.pdf”" });
      closePaper.focus();
      act(() => {
        fireEvent.click(closePaper);
      });
      const remaining = view.getByRole("tab", { name: "annual-report.pdf" });
      expect(document.activeElement === remaining).toBe(true);
    } finally {
      window.removeEventListener("keydown", onWindowKey);
    }
  });
});
