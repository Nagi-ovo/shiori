import "../../test/setupDom";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { fakePdfDocument } from "../../test/fakePdfEngine";
import { HASH, highlight, page } from "../../test/twoWindowDraft";

const { default: drafts } = await import("../../storage/drafts");
const { observedDraftVersion, rememberDraftVersion } = await import("../../storage/draftVersions");
const { useEditorStore } = await import("../store/store");
const { useDraftSync } = await import("./useDraftSync");

// The outgoing save, the local edit made before a decision, and the
// explicitly approved model have different authority to write a draft.
function latch() {
  let signal = () => {};
  const promise = new Promise<void>((resolve) => { signal = resolve; });
  return { promise, signal };
}

const source = { pages: [page], overlays: [] };
const saved = { ...source, overlays: [highlight("saved")] };
const local = { ...source, overlays: [highlight("local")] };

type Delay = "write" | "receipts" | "return" | "log-only" | "remove";

async function pendingSave(delay: Delay = "write") {
  const doc = fakePdfDocument();
  const file = { fileName: "report.pdf", bytes: new Uint8Array([1, 2]), fileSize: 2 };
  const write = (model: typeof saved) => drafts.put({
    id: HASH, fileName: file.fileName, fileSize: file.fileSize,
    pdfBytes: file.bytes, model, lastTouched: Date.now(),
  });
  const draftVersion = delay === "log-only" ? null : await write(saved);
  const editor = useEditorStore.getState();
  editor.setOpened({ ...file, doc, draftVersion }, [page]);
  editor.commitRestoredDraft(saved, [], delay === "receipts" ? ["c".repeat(64)] : []);
  const view = renderHook(({ disabled }) => useDraftSync(HASH, disabled), {
    initialProps: { disabled: false },
  });
  const started = latch();
  const release = latch();
  const remove = drafts.removeIfCurrent;
  const put = drafts.putIfCurrent;
  const merge = drafts.mergeLiveOperationReceipts;
  if (delay === "receipts") drafts.mergeLiveOperationReceipts = async (...args) => {
    started.signal();
    await release.promise;
    return merge(...args);
  };
  else if (delay === "remove") {
    drafts.removeIfCurrent = async (...args) => {
      started.signal();
      await release.promise;
      return remove(...args);
    };
    act(() => editor.undo());
  } else drafts.putIfCurrent = async (incoming) => {
    // Quota housekeeping can delay the return after the row committed.
    const written = delay === "write" ? null : await put(incoming);
    started.signal();
    await release.promise;
    return delay === "write" ? put(incoming) : written;
  };
  const flush = () => view.result.current.flushNowOrThrow();
  let writing = Promise.resolve();
  try {
    await act(async () => {
      writing = flush();
      await started.promise;
      await drafts.totalBytes();
    });
  } finally {
    drafts.removeIfCurrent = remove;
    drafts.putIfCurrent = put;
    drafts.mergeLiveOperationReceipts = merge;
  }
  const finish = async (joined = Promise.resolve()) => {
    await act(async () => {
      release.signal();
      await Promise.all([writing, joined]);
      await drafts.totalBytes();
    });
  };
  const pause = () => {
    view.rerender({ disabled: true });
    act(() => editor.restoreBaselineModel(source));
  };
  const reenable = () => view.rerender({ disabled: false });
  const resume = async () => {
    reenable();
    await act(async () => { await flush(); });
  };
  const status = () => view.result.current.status;
  return { editor, pause, resume, finish, doc, write, reenable, flush, status };
}

afterEach(async () => {
  cleanup();
  await drafts.remove(HASH);
});

test("opening the original during autosave does not drain a clean baseline into storage", async () => {
  const { pause, finish } = await pendingSave();
  try {
    pause();
  } finally {
    await finish();
  }
  expect((await drafts.get(HASH))?.model.overlays[0]?.id).toBe("saved");
});

test("a new edit waits for the decision even if a prior autosave is still running", async () => {
  const { pause, finish, resume, editor } = await pendingSave();
  try {
    pause();
    act(() => editor.commit(local));
  } finally {
    await finish();
  }
  expect((await drafts.get(HASH))?.model.overlays[0]?.id).toBe("saved");
  await resume();
  expect((await drafts.get(HASH))?.model.overlays[0]?.id).toBe("local");
});

test("a save awaiting receipts cannot use a newly approved version to write the old model", async () => {
  const { pause, finish, resume, doc, editor, write } = await pendingSave("receipts");
  const approved = { ...source, overlays: [highlight("other")] };
  let revision: string | null = null;
  try {
    pause();
    await act(async () => {
      const version = await write(approved);
      revision = version.revision;
      editor.commitRestoredDraft(approved, []);
      rememberDraftVersion({ doc, version });
      await drafts.totalBytes();
    });
  } finally {
    await finish();
  }
  expect((await drafts.get(HASH))?.model.overlays[0]?.id).toBe("other");
  expect((await drafts.get(HASH))?.revision ?? null).toBe(revision);
  await resume();
  expect((await drafts.get(HASH))?.model.overlays[0]?.id).toBe("other");
});

for (const delay of ["return", "log-only"] satisfies Delay[]) {
  test("a delayed write result must respect a subsequent deletion (" + delay + ")", async () => {
    const { pause, finish, doc, write } = await pendingSave(delay);
    try {
      pause();
      await act(async () => {
        await drafts.removeDraftPreservingLiveOperationReceipts(HASH);
        rememberDraftVersion({ doc, version: null });
        await write({ ...source, overlays: [highlight("different copy")] });
        await drafts.totalBytes();
      });
    } finally {
      await finish();
    }
    expect(observedDraftVersion(useEditorStore.getState().opened)).toBeNull();
    expect((await drafts.get(HASH))?.model.overlays[0]?.id).toBe("different copy");
  });
}

test("a delayed write result cannot disown a newly approved version", async () => {
  const { pause, finish, resume, doc, editor, write } = await pendingSave("return");
  const approved = { ...source, overlays: [highlight("approved")] };
  try {
    pause();
    await act(async () => {
      const version = await write(approved);
      editor.commitRestoredDraft(approved, []);
      rememberDraftVersion({ doc, version });
      await drafts.totalBytes();
    });
  } finally {
    await finish();
  }
  const stored = await drafts.get(HASH);
  expect(stored?.model.overlays[0]?.id).toBe("approved");
  expect(observedDraftVersion(useEditorStore.getState().opened)?.revision).toBe(stored?.revision ?? null);
  await resume();
  expect((await drafts.get(HASH))?.model.overlays[0]?.id).toBe("approved");
});

test("a flush captured before Open the original respects a decision that starts later", async () => {
  const bytes = new Uint8Array([1, 2]);
  const file = { fileName: "report.pdf", fileSize: bytes.length };
  const draftVersion = await drafts.put({
    ...file, id: HASH, pdfBytes: bytes, model: saved, lastTouched: Date.now(),
  });
  const editor = useEditorStore.getState();
  editor.setOpened({ ...file, doc: fakePdfDocument(), bytes, draftVersion }, [page]);
  editor.commitRestoredDraft(saved, []);
  const view = renderHook(({ disabled }) => useDraftSync(HASH, disabled), {
    initialProps: { disabled: false },
  });
  const earlierFlush = view.result.current.flushNowOrThrow;
  view.rerender({ disabled: true });
  act(() => editor.restoreBaselineModel(source));
  await act(async () => {
    await earlierFlush();
    await drafts.totalBytes();
  });
  expect((await drafts.get(HASH))?.model.overlays[0]?.id).toBe("saved");
});

test("an older write cannot recreate a draft after the reader discards it", async () => {
  const { pause, finish, doc } = await pendingSave();
  try {
    pause();
    await drafts.removeDraftPreservingLiveOperationReceipts(HASH);
    rememberDraftVersion({ doc, version: null });
  } finally {
    await finish();
  }
  expect(await drafts.get(HASH)).toBeUndefined();
});

test("a resumed, approved change reaches a joined flush without reviving the old model", async () => {
  const { pause, finish, reenable, flush, write, editor, doc } = await pendingSave();
  const accepted = { ...source, overlays: [highlight("approved")] };
  let joined = Promise.resolve();
  try {
    pause();
    const version = await write(accepted);
    rememberDraftVersion({ doc, version });
    act(() => editor.commitRestoredDraft(accepted, []));
    reenable();
    act(() => { joined = flush(); });
  } finally {
    await finish(joined);
  }
  expect((await drafts.get(HASH))?.model.overlays[0]?.id).toBe("approved");
  expect(observedDraftVersion(useEditorStore.getState().opened)?.revision)
    .toBe((await drafts.get(HASH))?.revision);
});

test("a normal edit can follow a committed write that is still doing housekeeping", async () => {
  const { finish, editor } = await pendingSave("return");
  try {
    act(() => editor.commit(local));
  } finally {
    await finish();
  }
  expect((await drafts.get(HASH))?.model.overlays[0]?.id).toBe("local");
});

test("clearing stored data still allows the first new edit to create a recovery copy", async () => {
  const { pause, finish, editor, resume } = await pendingSave();
  try {
    pause();
    await drafts.remove(HASH);
  } finally {
    await finish();
  }
  act(() => editor.commit(local));
  await resume();
  expect((await drafts.get(HASH))?.model.overlays[0]?.id).toBe("local");
});

test("a clean removal waiting to enter storage stops when a decision starts", async () => {
  const { editor, pause, finish } = await pendingSave("remove");
  try {
    pause();
    act(() => editor.commit(local));
  } finally {
    await finish();
  }
  expect((await drafts.get(HASH))?.model.overlays[0]?.id).toBe("saved");
});

test("a discarded draft cannot return through a quota retry or evict a different file", async () => {
  const { db } = await import("../../storage/draftsDb");
  const file = { fileName: "report.pdf", fileSize: 2, bytes: new Uint8Array([1, 2]) };
  const olderId = "8".repeat(64);
  const seed = { fileName: file.fileName, fileSize: 2, pdfBytes: file.bytes, model: saved };
  await drafts.put({ id: olderId, ...seed, lastTouched: 1 });
  const draftVersion = await drafts.put({ id: HASH, ...seed, lastTouched: 2 });
  const editor = useEditorStore.getState();
  const doc = fakePdfDocument();
  editor.setOpened({ ...file, doc, draftVersion }, [page]);
  editor.commitRestoredDraft(saved, []);

  const started = latch();
  const release = latch();
  const storage = Object.getOwnPropertyDescriptor(navigator, "storage");
  const full = () => {
    db.draftModels.hook("updating").unsubscribe(full);
    throw new DOMException("storage full", "QuotaExceededError");
  };
  db.draftModels.hook("updating", full);
  Object.defineProperty(navigator, "storage", {
    configurable: true,
    value: { estimate: async () => {
      started.signal();
      await release.promise;
      return { quota: 1 };
    } },
  });
  try {
    const view = renderHook(({ disabled }) => useDraftSync(HASH, disabled), {
      initialProps: { disabled: false },
    });
    let pending = Promise.resolve();
    try {
      await act(async () => {
        pending = view.result.current.flushNowOrThrow();
        await Promise.race([started.promise, pending.then(() => {
          throw new Error("The write finished before quota recovery");
        })]);
      });
      view.rerender({ disabled: true });
      await drafts.removeDraftPreservingLiveOperationReceipts(HASH);
      rememberDraftVersion({ doc, version: null });
    } finally {
      await act(async () => {
        release.signal();
        await pending;
      });
    }
    expect(await drafts.get(HASH)).toBeUndefined();
    expect((await drafts.get(olderId))?.model.overlays[0]?.id).toBe("saved");
    expect(view.result.current.failure).toBeNull();
  } finally {
    db.draftModels.hook("updating").unsubscribe(full);
    if (storage) Object.defineProperty(navigator, "storage", storage);
    else Reflect.deleteProperty(navigator, "storage");
    await drafts.remove(olderId);
  }
});

test("an interrupted save stops claiming progress while the draft is set aside", async () => {
  const { pause, finish, status } = await pendingSave("return");
  try {
    pause();
    expect(status()).toBe("idle");
  } finally {
    await finish();
  }
  expect(status()).toBe("idle");
});

test("an unapproved edit is visibly unsaved even after the old write finishes", async () => {
  const { pause, finish, editor, status, resume } = await pendingSave("return");
  try {
    pause();
    act(() => editor.commit(local));
    expect(status()).toBe("dirty");
  } finally {
    await finish();
  }
  expect(status()).toBe("dirty");
  await resume();
  expect(status()).toBe("saved");
});

test("a second reader can recover the last edit while continuous edits keep saving", async () => {
  const editor = useEditorStore.getState();
  const file = { fileName: "report.pdf", bytes: new Uint8Array([1, 2]), fileSize: 2 };
  editor.setOpened({ ...file, doc: fakePdfDocument() }, [page]);
  editor.commit(saved);
  const view = renderHook(() => useDraftSync(HASH));
  const first = latch();
  const second = latch();
  const start = latch();
  const next = latch();
  const put = drafts.putIfCurrent;
  let waiting = true;
  drafts.putIfCurrent = async (incoming) => {
    if (waiting) {
      waiting = false;
      start.signal();
      await first.promise;
    } else {
      next.signal();
      await second.promise;
    }
    return put(incoming);
  };
  let pending = Promise.resolve();
  try {
    await act(async () => {
      pending = view.result.current.flushNowOrThrow();
      await start.promise;
    });
    act(() => editor.commit({ overlays: [highlight("saved"), highlight("second")] }));
    await act(async () => {
      first.signal();
      await next.promise;
    });
    expect((await drafts.get(HASH))?.model.overlays.map((mark) => mark.id)).toEqual(["saved"]);
  } finally {
    drafts.putIfCurrent = put;
    await act(async () => {
      first.signal();
      second.signal();
      await pending;
    });
  }
  expect((await drafts.get(HASH))?.model.overlays.map((mark) => mark.id))
    .toEqual(["saved", "second"]);
});

test("a caller with just the observed version can still protect a newer copy", async () => {
  const { DraftSaveError } = await import("../../storage/drafts");
  const file = {
    id: HASH, fileName: "report.pdf", fileSize: 2, pdfBytes: new Uint8Array([1, 2]),
    lastTouched: Date.now(),
  };
  const older = await drafts.put({ ...file, model: saved });
  await drafts.put({ ...file, model: local });
  await expect(drafts.put({ ...file, model: saved, expectedVersion: older }))
    .rejects.toBeInstanceOf(DraftSaveError);
  expect((await drafts.get(HASH))?.model.overlays[0]?.id).toBe("local");
});


test("a fresh PDF handle with the same id cannot inherit another editor's pending cleanup", async () => {
  const { finish, editor, status } = await pendingSave();
  try {
    const draftVersion = observedDraftVersion(useEditorStore.getState().opened);
    act(() => editor.setOpened({
      fileName: "report.pdf", bytes: new Uint8Array([1, 2]), fileSize: 2,
      doc: fakePdfDocument(), draftVersion,
    }, [page]));
  } finally {
    await finish();
  }
  expect((await drafts.get(HASH))?.model.overlays[0]?.id).toBe("saved");
  expect(status()).toBe("idle");
});
