import "../../test/setupDom";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import {
  IDBKeyRange as FakeIDBKeyRange,
  indexedDB as fakeIndexedDB,
} from "fake-indexeddb";
import Dexie from "dexie";
import type { PdfDocument as PDFDocumentProxy } from "../../pdf/engine/types";
import type { PageModel } from "../../pdf/model/types";

// setupDom points global indexedDB at the in-memory fake but wires Dexie's
// dependency separately, so set both here.
Dexie.dependencies.indexedDB = fakeIndexedDB as unknown as IDBFactory;
Dexie.dependencies.IDBKeyRange = FakeIDBKeyRange as unknown as typeof IDBKeyRange;

const HASH = "deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef";

const page: PageModel = {
  id: "p1",
  sourceIndex: 0,
  rotation: 0,
  widthPt: 100,
  heightPt: 200,
};

function openDirtyDoc(useEditorStore: typeof import("../store/store").useEditorStore) {
  // Open a one-page doc, then commit a highlight so the model is dirty
  // relative to sourcePages — that is what makes the autosave want to write.
  act(() => {
    useEditorStore.getState().setOpened(
      {
        fileName: "sample.pdf",
        fileSize: 1234,
        doc: {} as PDFDocumentProxy,
        bytes: new Uint8Array([1, 2, 3, 4]),
      },
      [page],
    );
  });
  act(() => {
    useEditorStore.getState().commit({
      overlays: [
        {
          type: "highlight",
          id: "h1",
          pageId: "p1",
          rects: [{ x: 0, y: 0, w: 10, h: 10 }],
          color: "#ffff00",
          opacity: 0.4,
        },
      ],
    });
  });
}

describe("useDraftSync disabled gate", () => {
  beforeEach(() => {
    cleanup();
  });
  afterEach(() => {
    cleanup();
  });

  test("suspends autosave while disabled, then writes once re-enabled", async () => {
    const { useEditorStore } = await import("../store/store");
    const { default: drafts } = await import("../../storage/drafts");
    const { useDraftSync, SAVE_DEBOUNCE_MS } = await import("./useDraftSync");
    await drafts.remove(HASH);

    openDirtyDoc(useEditorStore);
    const completedOperationId = "a".repeat(64);
    act(() => {
      useEditorStore.setState({
        completedLiveOperationIds: new Set([completedOperationId]),
      });
    });

    const view = renderHook(
      ({ disabled }) => useDraftSync(HASH, disabled),
      { initialProps: { disabled: true } },
    );

    // Past the debounce window the draft must still not exist on disk: a
    // pending restore decision is protecting the un-restored draft.
    await new Promise((r) => setTimeout(r, SAVE_DEBOUNCE_MS + 200));
    expect(await drafts.get(HASH)).toBeUndefined();

    // Re-enabling (user restored or chose to continue) resumes persistence.
    view.rerender({ disabled: false });
    await waitFor(
      async () => {
        expect(await drafts.get(HASH)).toBeTruthy();
      },
      { timeout: 2000 },
    );

    // The save carries the undo history: one snapshot (the pre-commit,
    // overlay-free model) so the reopened draft can step back across sessions.
    const saved = await drafts.get(HASH);
    expect(saved?.history).toHaveLength(1);
    expect(saved?.history[0]?.overlays).toEqual([]);
    expect(saved?.completedLiveOperationIds).toEqual([completedOperationId]);

    await drafts.remove(HASH);
  });

  test("resuming after reviewing a newer draft saves against the approved revision", async () => {
    const { useEditorStore } = await import("../store/store");
    const { default: drafts } = await import("../../storage/drafts");
    const { rememberDraftVersion } = await import("../../storage/draftVersions");
    const { useDraftSync } = await import("./useDraftSync");
    await drafts.remove(HASH);
    openDirtyDoc(useEditorStore);
    const opened = useEditorStore.getState().opened;
    if (!opened) throw new Error("Missing test document");
    const view = renderHook(
      ({ disabled }) => useDraftSync(HASH, disabled),
      { initialProps: { disabled: true } },
    );
    try {
      // Another window saves while the decision is open. The user accepts
      // that version and adds a mark in the same editor, without a remount.
      const approved = await drafts.put({
        id: HASH, fileName: opened.fileName, fileSize: opened.fileSize,
        pdfBytes: opened.bytes, model: { pages: [page], overlays: [] }, lastTouched: 19,
      });
      rememberDraftVersion({ doc: opened.doc, version: approved });
      view.rerender({ disabled: false });
      await act(async () => { await view.result.current.flushNowOrThrow(); });
      expect((await drafts.get(HASH))?.model.overlays.map((o) => o.id)).toEqual(["h1"]);
    } finally {
      view.unmount();
      await drafts.remove(HASH);
    }
  });

  test("full Undo removes the old draft but preserves the Live receipt ledger", async () => {
    const { useEditorStore } = await import("../store/store");
    const { default: drafts } = await import("../../storage/drafts");
    const { useDraftSync } = await import("./useDraftSync");
    await drafts.remove(HASH);
    const operationId = "a".repeat(64);
    const overlay = {
      type: "highlight" as const,
      id: `live-highlight-${operationId}-1`,
      pageId: page.id,
      rects: [{ x: 0, y: 0, w: 10, h: 10 }],
      color: "#ffff00",
      opacity: 0.4,
    };

    act(() => {
      useEditorStore.getState().setOpened(
        {
          fileName: "sample.pdf",
          fileSize: 1234,
          doc: {} as PDFDocumentProxy,
          bytes: new Uint8Array([1, 2, 3, 4]),
        },
        [page],
      );
    });
    const view = renderHook(() => useDraftSync(HASH, false));
    act(() => {
      const prepared = useEditorStore
        .getState()
        .prepareOverlayBatchCommit([overlay], operationId);
      useEditorStore.getState().commitPreparedOverlayBatch(prepared);
    });
    await waitFor(
      async () => expect(await drafts.get(HASH)).toBeTruthy(),
      { timeout: 2000 },
    );

    act(() => useEditorStore.getState().undo());
    await waitFor(
      async () => expect(await drafts.get(HASH)).toBeUndefined(),
      { timeout: 2000 },
    );
    expect(await drafts.getLiveOperationReceipts(HASH)).toEqual([operationId]);

    view.unmount();
    await drafts.remove(HASH);
  });

  test("persists a receipt when commit and full Undo share one render batch", async () => {
    const { useEditorStore } = await import("../store/store");
    const { default: drafts } = await import("../../storage/drafts");
    const { useDraftSync } = await import("./useDraftSync");
    await drafts.remove(HASH);
    const operationId = "b".repeat(64);
    act(() => {
      useEditorStore.getState().setOpened(
        {
          fileName: "sample.pdf",
          fileSize: 1234,
          doc: {} as PDFDocumentProxy,
          bytes: new Uint8Array([1, 2, 3, 4]),
        },
        [page],
      );
    });
    const view = renderHook(() => useDraftSync(HASH, false));
    act(() => {
      const prepared = useEditorStore.getState().prepareOverlayBatchCommit(
        [
          {
            type: "rect",
            id: `live-rect-${operationId}-1`,
            pageId: page.id,
            rect: { x: 1, y: 2, w: 10, h: 12 },
            color: "#ff0000",
            strokeWidth: 1,
            fill: null,
          },
        ],
        operationId,
      );
      useEditorStore.getState().commitPreparedOverlayBatch(prepared);
      useEditorStore.getState().undo();
    });

    await waitFor(
      async () =>
        expect(await drafts.getLiveOperationReceipts(HASH)).toEqual([
          operationId,
        ]),
      { timeout: 2000 },
    );
    expect(await drafts.get(HASH)).toBeUndefined();
    view.unmount();
    await drafts.remove(HASH);
  });

  test("the same bytes at two paths save two drafts, receipts by content", async () => {
    const { useEditorStore } = await import("../store/store");
    const { default: drafts } = await import("../../storage/drafts");
    const { draftIdFor } = await import("../../storage/draftIdentity");
    const { useDraftSync } = await import("./useDraftSync");
    const atA = draftIdFor(HASH, { type: "path", path: "/docs/paper.pdf" });
    const atB = draftIdFor(HASH, { type: "path", path: "/docs/paper copy.pdf" });
    const operationId = "c".repeat(64);
    const view = renderHook(() => useDraftSync(HASH, false));
    const edit = async (path: string, id: string) => {
      act(() => {
        useEditorStore.getState().setOpened(
          {
            fileName: "paper.pdf",
            fileSize: 4,
            doc: {} as PDFDocumentProxy,
            bytes: new Uint8Array([1, 2, 3, 4]),
            path,
          },
          [page],
        );
      });
      act(() => {
        useEditorStore.setState({ completedLiveOperationIds: new Set([operationId]) });
        useEditorStore.getState().commit({
          overlays: [
            { type: "highlight", id, pageId: "p1", rects: [{ x: 0, y: 0, w: 1, h: 1 }], color: "#ffff00", opacity: 0.4 },
          ],
        });
      });
      await act(async () => {
        await view.result.current.flushNowOrThrow();
      });
    };
    try {
      await edit("/docs/paper.pdf", "a");
      await edit("/docs/paper copy.pdf", "b");
      const overlays = async (id: string) =>
        (await drafts.get(id))?.model.overlays.map((overlay) => overlay.id);
      expect(await overlays(atA)).toEqual(["a"]);
      expect(await overlays(atB)).toEqual(["b"]);
      expect(await drafts.get(HASH)).toBeUndefined();
      expect(await drafts.getLiveOperationReceipts(HASH)).toEqual([operationId]);
    } finally {
      view.unmount();
      await Promise.all([drafts.remove(atA), drafts.remove(atB), drafts.remove(HASH)]);
    }
  });

  test("suspension writes the crash-recovery log before IndexedDB finishes", async () => {
    // pagehide (a web tab closing) may tear the page down before the async
    // IndexedDB put is issued, so the synchronous tier must already hold the
    // edit made inside the 250 ms op-log debounce.
    const { useEditorStore } = await import("../store/store");
    const { default: drafts } = await import("../../storage/drafts");
    const { useDraftSync } = await import("./useDraftSync");
    const { clearOperationLog, readOperationLog } = await import(
      "../../storage/operationLog"
    );
    await drafts.remove(HASH);
    clearOperationLog(HASH);
    const originalPut = drafts.putIfCurrent;
    drafts.putIfCurrent = () => new Promise(() => {});

    try {
      openDirtyDoc(useEditorStore);
      const view = renderHook(() => useDraftSync(HASH, false));
      act(() => {
        void view.result.current.flushNow();
      });
      expect(
        readOperationLog(HASH)?.model.overlays.map((item) => item.id),
      ).toEqual(["h1"]);
      view.unmount();
    } finally {
      drafts.putIfCurrent = originalPut;
      clearOperationLog(HASH);
      await drafts.remove(HASH);
    }
  });

  // Undo back to the original deletes the saved draft, and cleanup can cut
  // that deletion short just like a put. The synchronous tier must then
  // outrank the stale draft, or the undone highlight comes back on reopen.
  async function saveThenUndoWithRemovalHeld() {
    const { useEditorStore } = await import("../store/store");
    const { default: drafts } = await import("../../storage/drafts");
    const { useDraftSync } = await import("./useDraftSync");
    const { clearOperationLog, readOperationLog } = await import(
      "../../storage/operationLog"
    );
    await drafts.remove(HASH);
    clearOperationLog(HASH);
    openDirtyDoc(useEditorStore);
    const view = renderHook(() => useDraftSync(HASH, false));
    await act(() => view.result.current.flushNow());
    expect(await drafts.get(HASH)).toBeTruthy();
    expect(readOperationLog(HASH)).toBeNull();

    const originalRemove = drafts.removeIfCurrent;
    let releaseRemoval!: () => void;
    const held = new Promise<void>((resolve) => {
      releaseRemoval = resolve;
    });
    drafts.removeIfCurrent = async (...args) => {
      await held;
      return originalRemove(...args);
    };
    act(() => useEditorStore.getState().undo());
    act(() => {
      void view.result.current.flushNow();
    });
    const restore = async () => {
      drafts.removeIfCurrent = originalRemove;
      view.unmount();
      clearOperationLog(HASH);
      await drafts.remove(HASH);
    };
    return { drafts, readOperationLog, releaseRemoval, restore };
  }

  test("suspension after Undo to the original outranks the stale draft", async () => {
    const { chooseDraftRecovery } = await import("../../workspace/intake/recovery");
    const { drafts, readOperationLog, restore } = await saveThenUndoWithRemovalHeld();
    try {
      // What the next open would restore if the page died right here.
      const recovery = chooseDraftRecovery(
        await drafts.get(HASH),
        readOperationLog(HASH),
        [page],
        [],
      );
      expect(recovery?.overlays).toEqual([]);
    } finally {
      await restore();
    }
  });

  test("suspension after Undo outranks the stale draft saved in the same millisecond", async () => {
    // The save and the suspension can share a Date.now() value; a tie used to
    // restore the stale draft.
    const { chooseDraftRecovery } = await import("../../workspace/intake/recovery");
    const clock = spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
    try {
      const { drafts, readOperationLog, restore } = await saveThenUndoWithRemovalHeld();
      try {
        const recovery = chooseDraftRecovery(
          await drafts.get(HASH),
          readOperationLog(HASH),
          [page],
          [],
        );
        expect(recovery?.overlays).toEqual([]);
      } finally {
        await restore();
      }
    } finally {
      clock.mockRestore();
    }
  });

  test("a deletion refused by a newer draft drops the clean log suspension wrote", async () => {
    const { drafts, readOperationLog, releaseRemoval, restore } =
      await saveThenUndoWithRemovalHeld();
    try {
      const saved = await drafts.get(HASH);
      // Another window saves the same document meanwhile; its draft wins.
      await drafts.put({ ...saved!, lastTouched: Date.now() + 1 });
      releaseRemoval();
      await waitFor(() => expect(readOperationLog(HASH)).toBeNull());
      expect(await drafts.get(HASH)).toBeTruthy();
    } finally {
      await restore();
    }
  });

  test("strict flush rejects when the durable draft write fails", async () => {
    const { useEditorStore } = await import("../store/store");
    const { default: drafts, DraftSaveError } = await import("../../storage/drafts");
    const { useDraftSync } = await import("./useDraftSync");
    const originalPut = drafts.putIfCurrent;
    const consoleError = spyOn(console, "error").mockImplementation(() => {});
    const originalError = new Error("simulated-write-failure");
    drafts.putIfCurrent = async () => {
      throw originalError;
    };

    try {
      openDirtyDoc(useEditorStore);
      const view = renderHook(
        ({ disabled }: { disabled: boolean }) => useDraftSync(HASH, disabled),
        { initialProps: { disabled: false } },
      );
      let failure: unknown;
      await act(async () => {
        try {
          await view.result.current.flushNowOrThrow();
        } catch (err) {
          failure = err;
        }
      });

      expect(failure).toBeInstanceOf(DraftSaveError);
      expect(failure instanceof Error && failure.message).toBe("simulated-write-failure");
      expect(failure instanceof Error && failure.cause === originalError).toBe(true);
      expect(view.result.current.status).toBe("error");
      expect(view.result.current.failure?.kind).toBe("transient");

      // Pausing for a restore decision retires the failed attempt. Enabling
      // writes again must wait for a new attempt before reporting an error.
      view.rerender({ disabled: true });
      expect(view.result.current.failure).toBeNull();
      view.rerender({ disabled: false });
      expect(view.result.current.failure).toBeNull();
      view.unmount();
    } finally {
      consoleError.mockRestore();
      drafts.putIfCurrent = originalPut;
      await drafts.remove(HASH);
    }
  });

  test("strict flush serializes writes and drains an edit made mid-save", async () => {
    const { useEditorStore } = await import("../store/store");
    const { default: drafts } = await import("../../storage/drafts");
    const { useDraftSync } = await import("./useDraftSync");
    await drafts.remove(HASH);

    const originalPut = drafts.putIfCurrent;
    let releaseFirstWrite!: () => void;
    const firstWriteGate = new Promise<void>((resolve) => {
      releaseFirstWrite = resolve;
    });
    let putCalls = 0;
    let activeWrites = 0;
    let maxActiveWrites = 0;
    drafts.putIfCurrent = async (incoming) => {
      putCalls += 1;
      activeWrites += 1;
      maxActiveWrites = Math.max(maxActiveWrites, activeWrites);
      try {
        if (putCalls === 1) await firstWriteGate;
        return await originalPut(incoming);
      } finally {
        activeWrites -= 1;
      }
    };

    try {
      openDirtyDoc(useEditorStore);
      const view = renderHook(() => useDraftSync(HASH, false));
      let strictFlush!: Promise<void>;
      act(() => {
        strictFlush = view.result.current.flushNowOrThrow();
      });
      await waitFor(() => expect(putCalls).toBe(1));

      act(() => {
        const current = useEditorStore.getState().model;
        useEditorStore.getState().commit({
          overlays: [
            ...current.overlays,
            {
              type: "highlight",
              id: "h2",
              pageId: "p1",
              rects: [{ x: 12, y: 0, w: 10, h: 10 }],
              color: "#00ffff",
              opacity: 0.4,
            },
          ],
        });
      });
      releaseFirstWrite();
      await act(async () => {
        await strictFlush;
      });

      expect(putCalls).toBe(2);
      expect(maxActiveWrites).toBe(1);
      expect((await drafts.get(HASH))?.model.overlays.map((item) => item.id)).toEqual([
        "h1",
        "h2",
      ]);
      view.unmount();
    } finally {
      releaseFirstWrite();
      drafts.putIfCurrent = originalPut;
      await drafts.remove(HASH);
    }
  });
});
