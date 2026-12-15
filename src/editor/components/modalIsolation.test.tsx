import "../../test/setupDom";
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, test } from "bun:test";
import { useRef } from "react";
import { useModalFocus } from "./useModalFocus";

function Dialog({ enabled = true }: { enabled?: boolean }) {
  const ref = useRef<HTMLDivElement | null>(null);
  useModalFocus({ panel: ref, active: enabled });
  return (
    <div ref={ref} data-testid="dialog">
      <button>inside</button>
    </div>
  );
}

// The hook walks up from the dialog to <body>, so the background has to be a
// real sibling chain rather than a detached fragment. Testing Library mounts
// into its own container, which would itself become the only sibling; mount the
// background beside that container instead.
function mountBackground(): HTMLElement {
  const background = document.createElement("div");
  background.setAttribute("data-testid", "background");
  background.innerHTML = "<button>behind</button>";
  document.body.appendChild(background);
  return background;
}

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

describe("modal background isolation", () => {
  test("marks siblings inert while mounted and clears them on unmount", () => {
    const background = mountBackground();
    expect(background.inert).toBe(false);

    const view = render(<Dialog />);
    expect(background.inert).toBe(true);
    // The dialog itself must stay reachable — inerting the whole page would
    // take the dialog down with it.
    expect(view.getByTestId("dialog").inert).toBe(false);

    view.unmount();
    expect(background.inert).toBe(false);
  });

  test("leaves the background alone when disabled", () => {
    const background = mountBackground();
    render(<Dialog enabled={false} />);
    expect(background.inert).toBe(false);
  });

  test("stacked dialogs unwind without releasing the outer one's marks", () => {
    const background = mountBackground();

    const outer = render(<Dialog />);
    expect(background.inert).toBe(true);

    const inner = render(<Dialog />);
    expect(background.inert).toBe(true);

    // The page must stay isolated until the last dialog closes.
    inner.unmount();
    expect(background.inert).toBe(true);

    outer.unmount();
    expect(background.inert).toBe(false);
  });

  test("replaces a toolbar while a dialog is open and releases removed content", async () => {
    const original = mountBackground();
    const view = render(<Dialog />);
    const replacement = document.createElement("nav");
    replacement.innerHTML = "<button>Find</button>";
    original.replaceWith(replacement);

    await waitFor(() => expect(replacement.inert).toBe(true));
    expect(original.inert).toBe(false);
    view.getByTestId("dialog").appendChild(replacement);
    await waitFor(() => expect(replacement.inert).toBe(false));
  });

  test("keeps new siblings isolated without taking over live or pre-inert regions", async () => {
    const before = mountBackground();
    before.inert = true;
    const view = render(<Dialog />);
    const caption = document.createElement("aside");
    caption.setAttribute("data-shiori-stays-live", "");
    document.body.appendChild(caption);
    const controls = document.createElement("button");
    view.getByTestId("dialog").before(controls);
    await waitFor(() => expect(controls.inert).toBe(true));
    expect(caption.inert).toBe(false);

    view.unmount();
    expect(controls.inert).toBe(false);
    expect(before.inert).toBe(true);
    const addedLater = mountBackground();
    await new Promise((resolve) => window.setTimeout(resolve, 0));
    expect(addedLater.inert).toBe(false);
  });

  test("a later dialog can use a host that used to be in the background", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const outer = render(<Dialog />);
    expect(host.inert).toBe(true);

    const inner = render(<Dialog />, { container: host });
    expect(host.inert).toBe(false);
    expect(outer.container.inert).toBe(true);
    inner.unmount();
    expect(host.inert).toBe(true);
    expect(outer.container.inert).toBe(false);
    outer.unmount();
    expect(host.inert).toBe(false);
  });

  test("closing the lower dialog first keeps the active one isolated", () => {
    const background = mountBackground();
    const lower = render(<Dialog />);
    const upper = render(<Dialog />);
    lower.unmount();
    expect(background.inert).toBe(true);
    expect(upper.container.inert).toBe(false);
    upper.unmount();
    expect(background.inert).toBe(false);
  });
});
