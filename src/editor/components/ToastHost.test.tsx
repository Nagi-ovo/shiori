import "../../test/setupDom";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import i18n from "../../i18n";
import { subscribe, toast, type ToastItem } from "../toast";
import { ToastHost } from "./ToastHost";
import { Modal } from "./ui";

function visibleToasts(): ToastItem[] {
  let latest: ToastItem[] = [];
  subscribe((items) => {
    latest = items;
  })();
  return latest;
}

beforeAll(async () => {
  await i18n.changeLanguage("en");
});

// The toast bus is module state; other suites in the same run can leave
// cards behind.
function dismissAll(): void {
  for (const item of visibleToasts()) toast.dismiss(item.id);
}

beforeEach(dismissAll);

afterEach(() => {
  act(dismissAll);
  cleanup();
});

describe("ToastHost dismissal", () => {
  test("the saved draft list replaces close notices and keeps unrelated actions", async () => {
    const { StorageControls } = await import("./SettingsStorage");
    const view = render(<ToastHost />);
    let retries = 0;
    act(() => {
      toast.show({ kind: "closedDraft", name: "notes.pdf" });
      toast.show({ kind: "closedDraft", name: "letter.pdf" });
      toast.showSaved("web", "export.pdf");
      toast.errorAction("Could not sync", { label: "Retry", onClick: () => retries++ });
    });

    const announcement = view.getByRole("status");
    expect(announcement.textContent).toContain("notes.pdf");
    expect(announcement.textContent).toContain("letter.pdf");
    expect(view.getByText("notes.pdf")).toBeTruthy();
    expect(view.getByText("letter.pdf")).toBeTruthy();

    const settings = render(<StorageControls />);
    await waitFor(() => expect(announcement.textContent).not.toContain("notes.pdf"));
    expect(announcement.textContent).toContain("export.pdf");
    expect(announcement.textContent).not.toContain("letter.pdf");
    expect(view.queryByText("notes.pdf")).toBeNull();
    expect(view.queryByText("letter.pdf")).toBeNull();
    expect(retries).toBe(0);
    fireEvent.click(view.getByRole("button", { name: "Retry" }));
    expect(retries).toBe(1);
    settings.unmount();
    expect(announcement.textContent).not.toContain("notes.pdf");
  });

  test("an error toast with an action closes without running the action", () => {
    let reselected = 0;
    const view = render(<ToastHost />);
    act(() => {
      toast.errorAction(
        "Couldn't restore tab",
        { label: "Choose file again", onClick: () => reselected++ },
        "README.md · The original file was moved or deleted",
      );
    });

    const close = view.getByRole("button", { name: "Close" });
    act(() => {
      fireEvent.click(close);
    });

    expect(view.queryByText("Couldn't restore tab")).toBeNull();
    expect(reselected).toBe(0);
  });

  test("a placement hint can give way to a success without withdrawing another message", () => {
    const view = render(<ToastHost />);
    const hint = "Scroll to show more of the page.";
    let clear: () => void = () => undefined;
    act(() => {
      toast.error("Could not save");
      clear = toast.hint(hint);
    });

    expect(view.getByRole("status").textContent).toBe(hint);
    expect(view.getByRole("alert").textContent).toBe("Could not save");
    expect(view.getAllByRole("button", { name: "Close" })).toHaveLength(2);
    act(() => {
      clear();
      toast.show("Annotation placed");
      clear();
    });
    expect(view.getByRole("status").textContent).toBe("Annotation placed");
    expect(view.getByRole("alert").textContent).toBe("Could not save");
    expect(view.queryByText(hint)).toBeNull();
  });

  test("a passive info toast can be closed before it times out", () => {
    const view = render(<ToastHost />);
    act(() => {
      toast.show("Copied");
    });

    act(() => {
      fireEvent.click(view.getByRole("button", { name: "Close" }));
    });

    expect(view.queryByText("Copied")).toBeNull();
  });

  test("each toast offers exactly one close control", () => {
    const view = render(<ToastHost />);
    act(() => {
      toast.error("Couldn't open file");
      toast.show("Saved");
    });

    expect(view.getAllByRole("button", { name: "Close" })).toHaveLength(2);
  });
});

function insideInert(node: Element): boolean {
  for (let el: Element | null = node; el; el = el.parentElement) {
    if ((el as HTMLElement).inert) return true;
  }
  return false;
}

describe("ToastHost above an open dialog", () => {
  // Modal marks everything outside itself inert, and the toast host renders
  // beside the dialogs. A toast fired while the Shortcuts sheet or Export is
  // open painted above the backdrop but was silent to screen readers and
  // ignored clicks on its close and action buttons.
  test("stays announced and clickable while a Modal is open", () => {
    const view = render(
      <>
        <Modal title="Export" onClose={() => undefined}>
          body
        </Modal>
        <ToastHost />
      </>,
    );
    act(() => {
      toast.show("3 annotations added");
    });

    const status = view.getByRole("status");
    expect(status.textContent).toContain("3 annotations added");
    expect(insideInert(status)).toBe(false);
    const close = view
      .getAllByRole("button", { name: "Close" })
      .find((button) => !button.closest("[role=dialog]"));
    expect(close).toBeTruthy();
    expect(insideInert(close!)).toBe(false);
  });
});

describe("current draft failures", () => {
  test("the active reason updates without moving focus or reordering another failure", () => {
    const view = render(<ToastHost />);
    const warn = toast.createDraftWarning();
    act(() => {
      warn({ kind: "transient" });
      toast.error("Another document could not open");
    });
    const [close] = view.getAllByRole("button", { name: "Close" });
    if (!close) throw new Error("Missing warning controls");
    close.focus();
    act(() => { warn({ kind: "quota" }); });
    expect(document.activeElement === close).toBe(true);
    expect(view.queryAllByText(i18n.t("drafts.saveTransientFailedToast")).length).toBe(0);
    expect(view.getByText(i18n.t("drafts.saveQuotaFailedToast"))).toBeTruthy();
    const announcement = view.getByRole("alert");
    expect(announcement.textContent?.endsWith("Another document could not open")).toBe(true);
    fireEvent.click(close);
    expect(announcement.textContent).toBe("Another document could not open");
  });

  test("one session cannot withdraw the same error in another session", () => {
    const view = render(<ToastHost />);
    const first = toast.createDraftWarning();
    const other = toast.createDraftWarning();
    const warning = i18n.t("drafts.saveQuotaFailedToast");
    act(() => {
      first({ kind: "quota" });
      other({ kind: "quota" });
      first(null);
    });
    expect(view.getByText(warning)).toBeTruthy();
    act(() => { other(null); });
    expect(view.getByRole("alert").textContent).toBe("");
  });

  test("a later failure can be announced after eviction, without reviving the old reason", () => {
    const view = render(<ToastHost />);
    const warn = toast.createDraftWarning();
    act(() => {
      warn({ kind: "quota" });
      for (const name of ["Notes.pdf", "Memo.pdf", "Plan.pdf", "Last.pdf"]) toast.showSaved("web", name);
    });
    const alert = view.getByRole("alert");
    expect(alert.textContent).toBe("");
    act(() => { warn({ kind: "transient" }); });
    expect(alert.textContent).toContain(i18n.t("drafts.saveTransientFailedDetail"));
    expect(view.queryAllByText(i18n.t("drafts.saveQuotaFailedToast")).length).toBe(0);
    act(() => { warn(null); });
    expect(alert.textContent).toBe("");
    expect(view.getByRole("status").textContent).toContain("Last.pdf");
  });
});
