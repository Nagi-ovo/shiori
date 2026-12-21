import "../../test/setupDom";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import i18n from "../../i18n";
import { subscribe, toast } from "../../editor/toast";
import { ToastHost } from "../../editor/components/ToastHost";
import { twoWindowsOnOneHandle } from "../../test/twoWindowDraft";
import { draftConflictChoice } from "../draftConflictChoice";
import { DraftConflictDialog } from "../render/DraftConflictDialog";

// Closing or reloading a web tab skips the in-app export-or-discard dialog, so
// the browser's own "Leave site?" prompt has to guard a copy whose draft save
// was refused for another window's newer work (audit B034). Ways it can fail:
// - a refused, unexported copy leaves without a prompt (the bug);
// - the prompt outlives the danger: after export, discard (even when a save in
//   flight is refused after it), a save that lands later, or on the next
//   document, nagging every normal close;
// - a new edit after export is unexported again but no longer held;
// - ordinary editing (dirty or saved, no refusal) starts asking;
// - the existing hold for pending text-source writes is lost.
// Desktop never arms it (CAPABILITIES.nativeWindowChrome): the native close
// guard asks instead. Tests run as the web build.

const flushPendingTextSources = async () => {};
const textSources = { pending: false };

async function webTabWithPersistence() {
  const { useDraftPersistence } = await import("./useDraftPersistence");
  return twoWindowsOnOneHandle((draftState, isExported) => {
    useDraftPersistence({
      draftState,
      flushPendingTextSources,
      hasPendingTextSourceWrites: textSources.pending,
      isExported,
    });
  });
}

/** Whether the browser would ask before reloading or closing the tab. */
function leaveIsHeld(): boolean {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

async function refusedTab() {
  const w = await webTabWithPersistence();
  w.openInThisWindow(await w.saveInWindowA("a-1"));
  await w.saveInWindowA("a-2");
  const refusal = await w.refuseEdit("b-1");
  return { ...w, refusal };
}

describe("useDraftPersistence on the web", () => {
  beforeEach(() => {
    cleanup();
    dismissNotices();
    textSources.pending = false;
  });
  afterEach(() => {
    cleanup();
  });

  test("a copy refused for another window's newer draft holds the tab until exported", async () => {
    const w = await refusedTab();
    try {
      expect(leaveIsHeld()).toBe(true);

      w.exportState.exported = true;
      expect(leaveIsHeld()).toBe(false);

      // A new edit is unexported again: leaving would lose it.
      w.exportState.exported = false;
      expect(await w.editAndFlush("b-2")).not.toBeNull();
      expect(leaveIsHeld()).toBe(true);
    } finally {
      await w.dispose();
    }
  });

  test("discarding the refused copy lets the tab close", async () => {
    const w = await refusedTab();
    try {
      act(() => {
        expect(w.refusal.discard()).toBe(true);
      });
      expect(leaveIsHeld()).toBe(false);
    } finally {
      await w.dispose();
    }
  });

  // A close can start a strict flush that is refused again only after the
  // reader discarded the copy; that late refusal must not re-arm the prompt.
  test("a late refusal after discard restores neither the prompt nor its warning", async () => {
    const ui = render(<ToastHost />);
    const w = await refusedTab();
    try {
      await act(async () => {
        w.edit("b-2");
        const inFlight = w.view.result.current.flushNowOrThrow().catch((err: unknown) => err);
        expect(w.refusal.discard()).toBe(true);
        expect(await inFlight).not.toBeNull();
      });
      expect(leaveIsHeld()).toBe(false);
      expect(ui.getByRole("alert").textContent).not.toContain(i18n.t("drafts.saveConflictToast"));
    } finally {
      await w.dispose();
    }
  });

  test("a save that lands after the refusal lets the tab close", async () => {
    const w = await refusedTab();
    try {
      // Reopened from the other window's latest draft, saving works again.
      w.openInThisWindow(await w.saveInWindowA("a-3"));
      expect(await w.editAndFlush("b-3")).toBeNull();
      expect(await w.overlays()).toEqual(["b-3"]);
      expect(leaveIsHeld()).toBe(false);
    } finally {
      await w.dispose();
    }
  });

  test("a refusal on one document does not hold the next", async () => {
    const w = await refusedTab();
    try {
      w.exportState.exported = true;
      expect(await w.flush()).toBeNull();
      // Another file goes on screen, with unexported edits of its own.
      w.openInThisWindow(null, "other-handle");
      w.exportState.exported = false;
      expect(leaveIsHeld()).toBe(false);
    } finally {
      await w.dispose();
    }
  });

  test("ordinary editing never asks before leaving", async () => {
    const w = await webTabWithPersistence();
    try {
      w.openInThisWindow(await w.saveInWindowA("a-1"));
      w.edit("b-1");
      expect(leaveIsHeld()).toBe(false);
      expect(await w.flush()).toBeNull();
      expect(leaveIsHeld()).toBe(false);
    } finally {
      await w.dispose();
    }
  });

  test("pending text-source writes still hold the tab", async () => {
    const w = await webTabWithPersistence();
    try {
      textSources.pending = true;
      w.view.rerender();
      expect(leaveIsHeld()).toBe(true);
      textSources.pending = false;
      w.view.rerender();
      expect(leaveIsHeld()).toBe(false);
    } finally {
      await w.dispose();
    }
  });
});

function dismissNotices() {
  const ids: number[] = [];
  subscribe((items) => {
    for (const item of items) ids.push(item.id);
  })();
  for (const id of ids) toast.dismiss(id);
}

// The leave prompt and alert describe different things. Export can
// release the prompt while the open document still cannot save locally.
describe("draft save notices", () => {
  beforeEach(async () => {
    cleanup();
    textSources.pending = false;
    dismissNotices();
    await i18n.changeLanguage("en");
  });

  afterEach(async () => {
    cleanup();
    dismissNotices();
    await i18n.changeLanguage("en");
  });

  for (const resolution of ["save", "undo", "reopen", "unmount", "restore"]) {
    test(`a refused close expires on ${resolution} without leaving the editor`, async () => {
      let leaves = 0;
      const w = await refusedTab();
      const ui = render(
        <DraftConflictDialog
          choice={draftConflictChoice}
          fileName="paper.pdf"
          onExport={() => {}}
        />,
      );
      try {
        const error = await w.flush();
        const offer = () => {
          expect(draftConflictChoice.handleBlockedLeave({
            error,
            leave: () => leaves++,
          })).toBe(true);
        };
        act(offer);
        expect(ui.queryByRole("dialog")).not.toBeNull();
        if (resolution === "unmount") w.view.unmount();
        else if (resolution === "reopen") w.openInThisWindow(null);
        else if (resolution === "restore") w.setDisabled(true);
        else {
          if (resolution === "undo") w.undo();
          else {
            const { default: drafts } = await import("../../storage/drafts");
            await drafts.remove(w.id);
          }
          expect(await w.flush()).toBeNull();
          expect(await w.overlays()).toEqual([resolution === "undo" ? "a-2" : "b-1"]);
        }
        expect(leaveIsHeld()).toBe(false);
        expect(ui.queryAllByRole("dialog")).toHaveLength(0);
        act(offer);
        expect(ui.queryAllByRole("dialog")).toHaveLength(0);
        expect(leaves).toBe(0);
      } finally {
        act(() => draftConflictChoice.current()?.dismiss());
        await w.dispose();
      }
    });
  }

  test("the conflict dialog takes over the warning without releasing the unsaved copy", async () => {
    let exports = 0;
    let leaves = 0;
    const ui = render(
      <>
        <ToastHost />
        <DraftConflictDialog
          choice={draftConflictChoice}
          fileName="paper.pdf"
          onExport={() => exports++}
        />
      </>,
    );
    const w = await refusedTab();
    const offer = async () => {
      const error = await w.flush();
      act(() => {
        expect(draftConflictChoice.handleBlockedLeave({
          error,
          leave: () => leaves++,
        })).toBe(true);
      });
    };
    try {
      const alert = ui.getByRole("alert");
      expect(alert.textContent).toContain(i18n.t("drafts.saveConflictToast"));
      act(() => { toast.error("Unrelated"); });
      await offer();
      expect(ui.getByRole("dialog").textContent).toContain(i18n.t("drafts.conflictLeaveBody"));
      expect(alert.textContent).toBe("Unrelated");
      // A second refusal can finish while the decision is still pending.
      expect(await w.flush()).not.toBeNull();
      expect(alert.textContent).toBe("Unrelated");
      fireEvent.click(ui.getByText(i18n.t("drafts.conflictLeaveKeep")));
      expect(leaveIsHeld()).toBe(true);
      expect(leaves).toBe(0);
      await act(async () => { await i18n.changeLanguage("ja"); });
      expect(alert.textContent).toBe("Unrelated");
      expect(await w.editAndFlush("b-2")).not.toBeNull();
      expect(alert.textContent).toContain(i18n.t("drafts.saveConflictToast"));
      await offer();
      fireEvent.click(ui.getByText(i18n.t("drafts.conflictLeaveExport")));
      expect(exports).toBe(1);
      expect(leaveIsHeld()).toBe(true);
      expect(alert.textContent).toBe("Unrelated");
      await offer();
      fireEvent.click(ui.getByText(i18n.t("drafts.conflictLeaveDiscard")));
      expect(leaves).toBe(1);
      expect(leaveIsHeld()).toBe(false);
      expect(alert.textContent).toBe("Unrelated");
      expect(await w.overlays()).toEqual(["a-2"]);
    } finally {
      act(() => draftConflictChoice.current()?.dismiss());
      await w.dispose();
    }
  });

  test("discard releases just the refused copy and the next edit can warn again", async () => {
    const ui = render(<ToastHost />);
    const w = await refusedTab();
    try {
      const warning = i18n.t("drafts.saveConflictToast");
      const alert = ui.getByRole("alert");
      expect(alert.textContent).toContain(warning);
      expect(ui.getByText(warning)).toBeTruthy();
      let retries = 0;
      act(() => {
        toast.errorAction("Failed to open", { label: "Retry", onClick: () => retries++ });
        toast.showSaved("web", "notes.pdf");
      });
      act(() => { expect(w.refusal.discard()).toBe(true); });

      expect(leaveIsHeld()).toBe(false);
      expect(ui.queryAllByText(warning).length).toBe(0);
      expect(alert.textContent).toBe("Failed to open");
      expect(ui.getByRole("status").textContent).toContain("notes.pdf");
      fireEvent.click(ui.getByRole("button", { name: "Retry" }));
      expect(retries).toBe(1);
      expect(await w.editAndFlush("b-2")).not.toBeNull();
      expect(alert.textContent).toContain(warning);
      expect(leaveIsHeld()).toBe(true);
      expect(await w.overlays()).toEqual(["a-2"]);
    } finally {
      await w.dispose();
    }
  });

  test("a failure stays through another edit and clears on a successful retry", async () => {
    const ui = render(<ToastHost />);
    const w = await refusedTab();
    try {
      const warning = i18n.t("drafts.saveConflictToast");
      const alert = ui.getByRole("alert");
      const close = ui.getByRole("button", { name: "Close" });
      close.focus();
      w.edit("b-2");
      expect(alert.textContent).toContain(warning);
      expect(await w.flush()).not.toBeNull();
      expect(ui.getAllByText(warning)).toHaveLength(1);
      expect(document.activeElement === close).toBe(true);

      // The other writer undoes to the source. This reader can save again.
      const { default: drafts } = await import("../../storage/drafts");
      await drafts.remove(w.id);
      w.edit("b-3");
      expect(alert.textContent).toContain(warning);
      expect(await w.flush()).toBeNull();
      expect(await w.overlays()).toEqual(["b-3"]);
      expect(leaveIsHeld()).toBe(false);
      expect(alert.textContent).toBe("");
      expect(ui.queryAllByText(warning).length).toBe(0);
    } finally {
      await w.dispose();
    }
  });

  test("only a new failure breaks a dismissal, even when React batches the retry", async () => {
    const ui = render(<ToastHost />);
    const w = await refusedTab();
    try {
      const alert = ui.getByRole("alert");
      await act(async () => { await i18n.changeLanguage("ja"); });
      expect(alert.textContent).toContain(i18n.t("drafts.saveConflictToast"));
      expect(ui.getByText(i18n.t("drafts.saveConflictDetail"))).toBeTruthy();
      fireEvent.click(ui.getByRole("button", { name: i18n.t("common.close") }));
      expect(alert.textContent).toBe("");
      expect(leaveIsHeld()).toBe(true);
      await act(async () => { await i18n.changeLanguage("zh"); });
      expect(alert.textContent).toBe("");
      expect(await w.flush()).not.toBeNull();
      expect(alert.textContent).toContain(i18n.t("drafts.saveConflictDetail"));
      expect(ui.getByText(i18n.t("drafts.saveConflictToast"))).toBeTruthy();
    } finally {
      await w.dispose();
    }
  });

  test("a different handle and an identical reopen both retire the old warning", async () => {
    const ui = render(<ToastHost />);
    const w = await refusedTab();
    try {
      const alert = ui.getByRole("alert");
      expect(alert.textContent).toContain(i18n.t("drafts.saveConflictToast"));
      w.openInThisWindow(await w.saveInWindowA("a-3"));
      expect(alert.textContent).toBe("");
      await w.saveInWindowA("a-4");
      expect(await w.editAndFlush("b-4")).not.toBeNull();
      expect(alert.textContent).toContain(i18n.t("drafts.saveConflictToast"));
      w.openInThisWindow(null, "another-handle");
      expect(alert.textContent).toBe("");
      expect(leaveIsHeld()).toBe(false);
    } finally {
      await w.dispose();
    }
  });

  test("an exported copy releases the quit prompt but keeps local status until unmount", async () => {
    const ui = render(<ToastHost />);
    const w = await refusedTab();
    const alert = ui.getByRole("alert");
    try {
      w.exportState.exported = true;
      expect(await w.flush()).toBeNull();
      expect(leaveIsHeld()).toBe(false);
      expect(alert.textContent).toContain(i18n.t("drafts.saveConflictToast"));
    } finally {
      await w.dispose();
    }
    expect(alert.textContent).toBe("");
  });
});
