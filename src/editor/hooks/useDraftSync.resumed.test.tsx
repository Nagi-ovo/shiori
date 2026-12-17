import "../../test/setupDom";
import { act, cleanup } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { highlight, page, twoWindowsOnOneHandle } from "../../test/twoWindowDraft";
import { chooseDraftRecovery } from "../../workspace/intake/recovery";

const { default: drafts } = await import("../../storage/drafts");
const { readOperationLog, writeOperationLog } = await import("../../storage/operationLog");

afterEach(cleanup);

async function refusedWindow() {
  const w = await twoWindowsOnOneHandle();
  w.openInThisWindow(null);
  const other = await w.saveInWindowA("other");
  expect(await w.editAndFlush("mine")).not.toBeNull();
  expect(w.view.result.current.holdsRefusedEdits).toBe(true);
  return { ...w, other };
}

async function recovered({ id }: { id: string }) {
  const stored = await drafts.get(id);
  const recovery = chooseDraftRecovery(stored, readOperationLog(id), [page], []);
  return recovery?.overlays.map((overlay) => overlay.id);
}

test("the first edit after a successful retry has a recoverable backup", async () => {
  const w = await refusedWindow();
  try {
    await drafts.remove(w.id);
    expect(await w.flush()).toBeNull();
    expect(w.view.result.current.holdsRefusedEdits).toBe(false);
    expect(await w.overlays()).toEqual(["mine"]);
    w.edit("next");
    await act(() => Bun.sleep(380));
    expect(await w.overlays()).toEqual(["mine"]);
    expect(await recovered(w)).toEqual(["next"]);
  } finally {
    await w.dispose();
  }
});

for (const resume of ["reopen", "undo"]) {
  test(`an empty draft after ${resume} enables recovery on this file`, async () => {
    const w = await refusedWindow();
    try {
      await drafts.remove(w.id);
      if (resume === "reopen") w.openInThisWindow(null);
      else w.undo();
      expect(await w.flush()).toBeNull();
      expect(w.view.result.current.holdsRefusedEdits).toBe(false);
      w.edit("next");
      await act(() => Bun.sleep(380));
      expect(await w.overlays()).toBeUndefined();
      expect(await recovered(w)).toEqual(["next"]);
    } finally {
      await w.dispose();
    }
  });
}

test("Undo can end a refusal without granting access to another writer's backup", async () => {
  const w = await refusedWindow();
  try {
    const next = { pages: [page], overlays: [highlight("other next")] };
    writeOperationLog(w.id, next, w.other.lastTouched + 1, w.other);
    w.undo();
    expect(await w.flush()).toBeNull();
    expect(w.view.result.current.holdsRefusedEdits).toBe(false);
    expect(await recovered(w)).toEqual(["other next"]);

    w.edit("another try");
    await act(() => Bun.sleep(380));
    expect(await recovered(w)).toEqual(["other next"]);
    expect(await w.flush()).not.toBeNull();
    expect(w.view.result.current.holdsRefusedEdits).toBe(true);
    expect(await w.overlays()).toEqual(["other"]);
    expect(await recovered(w)).toEqual(["other next"]);
  } finally {
    await w.dispose();
  }
});

test("a pending restore cannot authorize an old discard or unprotect another writer", async () => {
  const w = await refusedWindow();
  try {
    const error = await w.flush();
    const { DraftConflict } = await import("./draftRecovery");
    if (!(error instanceof DraftConflict)) throw new Error("Expected a refused write");
    w.setDisabled(true);
    act(() => { expect(error.discard()).toBe(false); });
    w.edit("pending");
    expect(await w.flush()).toBeNull();
    expect(await w.overlays()).toEqual(["other"]);
    w.setDisabled(false);
    await act(() => Bun.sleep(380));
    expect(readOperationLog(w.id)).toBeNull();
    expect(await w.flush()).not.toBeNull();
    expect(w.view.result.current.holdsRefusedEdits).toBe(true);
    expect(await w.overlays()).toEqual(["other"]);
  } finally {
    await w.dispose();
  }
});

test("suspension protects the new edit before an unavailable retry finishes", async () => {
  const w = await refusedWindow();
  const put = drafts.putIfCurrent;
  try {
    await drafts.remove(w.id);
    expect(await w.flush()).toBeNull();
    drafts.putIfCurrent = async () => { throw new Error("unavailable"); };
    w.edit("before pagehide");
    await act(async () => { await w.view.result.current.flushNow(); });
    expect(w.view.result.current.failure?.kind).toBe("transient");
    expect(await w.overlays()).toEqual(["mine"]);
    expect(await recovered(w)).toEqual(["before pagehide"]);
  } finally {
    drafts.putIfCurrent = put;
    await w.dispose();
  }
});

test("a queued edit can be recovered if the retry succeeds but its follow-up fails", async () => {
  const w = await refusedWindow();
  const put = drafts.putIfCurrent;
  let resume = () => {};
  let committed = () => {};
  const pause = new Promise<void>((resolve) => { resume = resolve; });
  const accepted = new Promise<void>((resolve) => { committed = resolve; });
  let writing = Promise.resolve();
  try {
    await drafts.remove(w.id);
    drafts.putIfCurrent = async (incoming) => {
      const version = await put(incoming);
      committed();
      await pause;
      return version;
    };
    // Let IndexedDB finish, then delay its response like quota housekeeping.
    await act(async () => {
      writing = w.view.result.current.flushNow();
      await accepted;
    });
    drafts.putIfCurrent = async () => { throw new Error("unavailable"); };
    w.edit("while saving");
    await act(() => Bun.sleep(380));
    await act(async () => {
      resume();
      await writing;
    });
    expect(await w.overlays()).toEqual(["mine"]);
    expect(w.view.result.current.failure?.kind).toBe("transient");
    expect(w.view.result.current.holdsRefusedEdits).toBe(false);
    expect(await recovered(w)).toEqual(["while saving"]);
  } finally {
    resume();
    await writing;
    drafts.putIfCurrent = put;
    await w.dispose();
  }
});

// A different reader may have replaced the quick backup between the timer
// and a refused save. Equal millisecond timestamps are not writer identity.
test("a refusal keeps another revision's backup with the same timestamp", async () => {
  const w = await twoWindowsOnOneHandle();
  try {
    w.openInThisWindow(null);
    const other = await w.saveInWindowA("other");
    w.edit("mine");
    await act(() => Bun.sleep(380));
    const log = readOperationLog(w.id);
    if (!log) throw new Error("Missing early backup");
    const next = { pages: [page], overlays: [highlight("other next")] };
    writeOperationLog(w.id, next, log.lastTouched, other);
    expect(await recovered(w)).toEqual(["other next"]);
    expect(await w.flush()).not.toBeNull();
    expect(await recovered(w)).toEqual(["other next"]);
  } finally {
    await w.dispose();
  }
});
