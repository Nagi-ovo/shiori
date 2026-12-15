import "../../test/setupDom";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, test } from "bun:test";
import { useRef, type ReactNode } from "react";
import { useModalFocus } from "./useModalFocus";

function Trap({ label, enabled = true }: { label: string; enabled?: boolean }) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  useModalFocus({ panel: panelRef, active: enabled });
  return (
    <div ref={panelRef} data-shiori-modal-open="" tabIndex={-1}>
      <button data-testid={`${label}-first`}>{label} first</button>
      <button data-testid={`${label}-last`}>{label} last</button>
    </div>
  );
}

function pressTab(shiftKey = false): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key: "Tab",
    shiftKey,
    bubbles: true,
    cancelable: true,
  });
  (document.activeElement ?? document.body).dispatchEvent(event);
  return event;
}

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

describe("modal keyboard focus", () => {
  test("single trap wraps Tab from last back to first", () => {
    const view = render(<Trap label="only" />);
    view.getByTestId("only-last").focus();

    const event = pressTab();

    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(view.getByTestId("only-first"));
  });

  test("only the top trap acts when two traps are mounted", () => {
    const view = render(
      <>
        <Trap label="lower" />
        <Trap label="upper" />
      </>,
    );
    // Tab in the middle of the upper panel must fall through to the
    // browser untouched. With both handlers live, the lower trap saw
    // focus outside its panel and hijacked the event.
    view.getByTestId("upper-first").focus();
    const passThrough = pressTab();
    expect(passThrough.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(view.getByTestId("upper-first"));

    // Wrapping still happens, and only within the upper panel.
    view.getByTestId("upper-last").focus();
    const wrapped = pressTab();
    expect(wrapped.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(view.getByTestId("upper-first"));
  });

  test("lower trap takes over when the top trap unmounts", () => {
    const view = render(
      <>
        <Trap label="lower" />
        <Trap label="upper" />
      </>,
    );
    // Keep the fragment shape so React unmounts only the upper trap.
    view.rerender(
      <>
        <Trap label="lower" />
      </>,
    );
    (document.activeElement as HTMLElement | null)?.blur();

    const event = pressTab();

    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(view.getByTestId("lower-first"));
  });

  test("top trap keeps working when a lower trap deactivates first", () => {
    const view = render(
      <>
        <Trap label="lower" />
        <Trap label="upper" />
      </>,
    );
    view.rerender(
      <>
        <Trap label="lower" enabled={false} />
        <Trap label="upper" />
      </>,
    );
    view.getByTestId("upper-last").focus();

    const event = pressTab();

    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(view.getByTestId("upper-first"));
  });
});

function expectFocused(control: HTMLElement) {
  expect(control === document.activeElement).toBe(true);
}

function Dialog({ children }: { children: ReactNode }) {
  const panel = useRef<HTMLDivElement>(null);
  useModalFocus({ panel });
  return (
    <div ref={panel} role="dialog" data-shiori-modal-open="" tabIndex={-1}>
      {children}
    </div>
  );
}

describe("dialog keyboard entry", () => {
  test("the focused panel enters at the correct end of the top dialog", () => {
    const view = render(
      <>
        <Trap label="lower" />
        <Dialog>
          <button>Close</button>
          <button>Export</button>
        </Dialog>
      </>,
    );
    const panel = view.getByRole("dialog");
    panel.focus();
    expect(pressTab(true).defaultPrevented).toBe(true);
    expectFocused(view.getByText("Export"));

    panel.focus();
    expect(pressTab().defaultPrevented).toBe(true);
    expectFocused(view.getByText("Close"));
  });

  test("unavailable controls cannot take focus at either boundary", () => {
    const view = render(
      <Dialog>
        <div inert><button>Background</button></div>
        <button disabled tabIndex={0}>Busy</button>
        <button tabIndex={-1}>Skip</button>
        <button>Cancel</button>
        <div hidden><button>Later</button></div>
        <input type="hidden" tabIndex={0} />
        <div style={{ display: "none" }}><button>Collapsed</button></div>
      </Dialog>,
    );
    const cancel = view.getByText("Cancel");
    cancel.focus();
    for (const reverse of [false, true]) {
      expect(pressTab(reverse).defaultPrevented).toBe(true);
      expectFocused(cancel);
    }

    view.rerender(<Dialog><button disabled>Busy</button></Dialog>);
    for (const reverse of [false, true]) {
      expect(pressTab(reverse).defaultPrevented).toBe(true);
      expectFocused(view.getByRole("dialog"));
    }
  });

  test("feedback at an edge wraps but interior navigation stays native", () => {
    const view = render(
      <Dialog>
        <div tabIndex={-1}>Warning</div>
        <button>Back</button>
        <div tabIndex={-1}>Details</div>
        <button>Review</button>
        <div tabIndex={-1}>Error</div>
      </Dialog>,
    );
    view.getByText("Warning").focus();
    pressTab(true);
    expectFocused(view.getByText("Review"));
    view.getByText("Error").focus();
    pressTab();
    expectFocused(view.getByText("Back"));

    view.getByText("Details").focus();
    expect(pressTab().defaultPrevented).toBe(false);
    expect(pressTab(true).defaultPrevented).toBe(false);
  });

  test("disabled actions leave the checked radio as the group's tab stop", () => {
    const view = render(
      <Dialog>
        <button disabled>Close</button>
        <input type="radio" name="size" aria-label="Original" />
        <input type="radio" name="size" aria-label="Standard" defaultChecked />
        <input type="radio" name="size" aria-label="Small" />
        <button disabled>Exporting</button>
      </Dialog>,
    );
    const standard = view.getByLabelText("Standard");
    standard.focus();
    for (const reverse of [false, true]) {
      expect(pressTab(reverse).defaultPrevented).toBe(true);
      expectFocused(standard);
      expect(standard.matches(":checked")).toBe(true);
    }
  });

  test("a group with no enabled selection can enter from either end", () => {
    const view = render(
      <Dialog>
        <input type="radio" name="pages" aria-label="All" />
        <input type="radio" name="pages" aria-label="Current" disabled defaultChecked />
        <input type="radio" name="pages" aria-label="Range" />
      </Dialog>,
    );
    view.getByRole("dialog").focus();
    pressTab(true);
    expectFocused(view.getByLabelText("Range"));
    pressTab();
    expectFocused(view.getByLabelText("All"));
  });
});
