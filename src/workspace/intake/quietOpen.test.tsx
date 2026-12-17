import "../../test/setupDom";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { StrictMode, type ReactNode } from "react";
import type { HistoryEntry, PdfEditorStoreApi } from "../../editor/store/store";
import { isFormFieldName } from "../../pdf/forms/model";
import type { DocumentModel } from "../../pdf/model/types";
import { draftIdForPayload } from "../../storage/draftIdentity";
import { sha256Hex } from "../../storage/hash";
import type { SuspendedPdfSnapshot } from "../../storage/runtimeSessions";
import { highlight, page } from "../../test/twoWindowDraft";
import { bytes, fakePorts, workspace } from "./testing";
import type { IntakePorts, PdfOpenInput } from "./types";

const { drafts, __draftsTest } = await import("../../storage/drafts");
const { readOperationLog, writeOperationLog } = await import("../../storage/operationLog");
const { claimDraft } = await import("../../storage/draftClaim");
const { EditorStoreContext } = await import("../../editor/store/store");
const { useDraftSync } = await import("../../editor/hooks/useDraftSync");
const { openPdf } = await import("./openPdf");
const { capturePdfSession } = await import("./pdfRecovery");

// Open through intake, then attach the same draft controller used in a PDF
// tab. A controller can be mounted long after the document was opened.
const report = { name: "form.pdf", size: 4, bytes: bytes(22, 5, 3, 1) };
const path = { ...report, path: "/docs/form.pdf" };
const handle = { ...report, webFileHandleId: "signed" };
const hash = await sha256Hex(report.bytes);
const pages = [page, { ...page, id: "p2", sourceIndex: 1 }];
const original: DocumentModel = { pages, overlays: [] };
const marked = { pages, overlays: [highlight("first")] };
const later = { pages, overlays: [highlight("second")] };

async function save({
  id = hash,
  model = marked,
  history = [original],
  lastTouched = 100,
}: {
  id?: string;
  model?: DocumentModel;
  history?: HistoryEntry[];
  lastTouched?: number;
} = {}) {
  return drafts.put({
    id, fileName: report.name, fileSize: report.size, pdfBytes: report.bytes,
    model, history, lastTouched,
  });
}

async function read({
  file = report,
  snapshot,
  claim = claimDraft,
}: {
  file?: PdfOpenInput;
  snapshot?: SuspendedPdfSnapshot;
  claim?: IntakePorts["drafts"]["claim"];
} = {}) {
  const store = workspace();
  const { ports, editors } = fakePorts(store, {
    drafts: { ...drafts, claim, readOperationLog },
  });
  await openPdf(file, { runtimeSnapshot: snapshot }, ports);
  const [tab] = store.getState().tabs;
  const editor = tab && editors.get(tab.id);
  if (!tab || !editor) throw new Error("Missing PDF editor");
  return {
    editor,
    suspend: () => structuredClone(capturePdfSession({ editor, tab })),
  };
}

function attach(editor: PdfEditorStoreApi) {
  const view = renderHook(() => useDraftSync(hash), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <StrictMode>
        <EditorStoreContext.Provider value={editor}>{children}</EditorStoreContext.Provider>
      </StrictMode>
    ),
  });
  const flush = async () => {
    await act(async () => { await view.result.current.flushNowOrThrow(); });
  };
  return { flush, detach: view.unmount, status: () => view.result.current };
}

async function expectConflict(flush: () => Promise<void>) {
  const errors = spyOn(console, "error").mockImplementation(() => {});
  try {
    await expect(flush()).rejects.toMatchObject({ kind: "conflict" });
  } finally {
    errors.mockRestore();
  }
}

async function reset() {
  await __draftsTest.reset();
  localStorage.clear();
}
beforeEach(reset);
afterEach(async () => {
  cleanup();
  await reset();
});

for (const [name, file] of Object.entries<PdfOpenInput>({ drop: report, path, handle })) {
  test(`a passive ${name} open preserves the saved time, revision and Undo steps`, async () => {
    const id = draftIdForPayload(hash, file);
    const version = await save({ id, model: later, history: [original, marked] });
    const { editor } = await read({ file });
    const controller = attach(editor);
    await controller.flush();
    expect(await drafts.get(id)).toMatchObject(version);
    expect(controller.status()).toMatchObject({ status: "saved", lastTouched: 100 });
    act(() => editor.getState().undo());
    expect(editor.getState().model.overlays[0]?.id).toBe("first");
    act(() => editor.getState().undo());
    expect(editor.getState().undoStack).toHaveLength(0);
    await controller.flush();
    expect(await drafts.get(id)).toBeUndefined();
    act(() => editor.getState().redo());
    await controller.flush();
    expect((await drafts.get(id))?.model.overlays[0]?.id).toBe("first");
  });
}

test("only the second writer is refused when two readers open the same draft", async () => {
  await save();
  const a = await read();
  const b = await read();
  const first = attach(a.editor);
  const other = attach(b.editor);
  await other.flush();
  act(() => a.editor.getState().commit(later));
  await first.flush();
  act(() => b.editor.getState().commit({ overlays: [highlight("stale")] }));
  await expectConflict(other.flush);
  expect((await drafts.get(hash))?.model.overlays[0]?.id).toBe("second");
  expect(b.editor.getState().model.overlays[0]?.id).toBe("stale");
  expect(readOperationLog(hash)).toBeNull();
});

test("an edit before first attach is saved once even after returning to the tab", async () => {
  await save();
  const { editor } = await read();
  editor.getState().commit(later);
  const first = attach(editor);
  await first.flush();
  first.detach();
  const written = await drafts.get(hash);
  expect(written?.model.overlays[0]?.id).toBe("second");
  await attach(editor).flush();
  expect(await drafts.get(hash)).toEqual(written);
});

test("Undo before first attach removes the last saved edit", async () => {
  await save();
  const { editor } = await read();
  editor.getState().undo();
  expect(editor.getState().undoStack).toHaveLength(0);
  await attach(editor).flush();
  expect(await drafts.get(hash)).toBeUndefined();
});

test("a pending recovery can replace a draft, including an Undo back to the source", async () => {
  const base = await save();
  expect(writeOperationLog(hash, later, 120, base)).toBe("written");
  const { editor } = await read();
  await attach(editor).flush();
  const promoted = await drafts.get(hash);
  if (!promoted) throw new Error("Recovery was not promoted");
  expect(promoted.model.overlays[0]?.id).toBe("second");
  expect(promoted.history).toHaveLength(2);
  expect(readOperationLog(hash)).toBeNull();
  const { revision, lastTouched } = promoted;
  expect(writeOperationLog(hash, original, lastTouched + 1, {
    revision: revision ?? null, lastTouched,
  })).toBe("written");
  const clean = await read();
  await attach(clean.editor).flush();
  expect(await drafts.get(hash)).toBeUndefined();
  expect(readOperationLog(hash)).toBeNull();
});

test("a later log over a different revision neither changes nor replaces the saved work", async () => {
  const version = await save();
  writeOperationLog(hash, later, 500, { ...version, revision: "other" });
  const { editor } = await read();
  await attach(editor).flush();
  expect(editor.getState().model.overlays[0]?.id).toBe("first");
  expect(await drafts.get(hash)).toMatchObject(version);
  expect(readOperationLog(hash)?.model.overlays[0]?.id).toBe("second");
});

test("a log with no row is saved even when there is no safe Undo step", async () => {
  const swapped = { pages: [...pages].reverse(), overlays: [highlight("reordered")] };
  writeOperationLog(hash, swapped, 50, null);
  const reader = await read();
  expect(reader.editor.getState().undoStack).toHaveLength(0);
  const resumed = await read({ snapshot: reader.suspend() });
  await attach(resumed.editor).flush();
  expect((await drafts.get(hash))?.model.pages.map(p => p.sourceIndex)).toEqual([1, 0]);
  expect(readOperationLog(hash)).toBeNull();
});

test("a history-free legacy draft can Undo once without switching physical page order", async () => {
  const version = await save({ history: [] });
  const { editor } = await read();
  const controller = attach(editor);
  await controller.flush();
  expect(await drafts.get(hash)).toMatchObject(version);
  act(() => editor.getState().undo());
  expect(editor.getState().undoStack).toHaveLength(0);
  await controller.flush();
  expect(await drafts.get(hash)).toBeUndefined();
});

test("a failed claim still copies to its destination without touching a sibling", async () => {
  const source = await save();
  const other = draftIdForPayload(hash, handle);
  const sibling = await save({ id: other, model: later });
  const { editor } = await read({ file: path, claim: async () => hash });
  await attach(editor).flush();
  expect((await drafts.get(draftIdForPayload(hash, path)))?.model.overlays[0]?.id).toBe("first");
  expect(await drafts.get(other)).toMatchObject(sibling);
  expect(await drafts.get(hash)).toMatchObject(source);
});

test("a restored form and partially undone Live batch keep their own timeline", async () => {
  const name = "Applicant";
  if (!isFormFieldName(name)) throw new Error("Invalid field");
  const operationId = "c".repeat(64);
  const first = highlight(`live-highlight-${operationId}-1`);
  const second = highlight(`live-highlight-${operationId}-2`);
  const beforeBatch: DocumentModel = {
    ...original, formEdits: [{ kind: "text", name, value: "李" }],
  };
  const version = await save({
    model: { ...beforeBatch, overlays: [first] },
    history: [
      original,
      { kind: "overlay-batch", operationId, cursor: 1, overlays: [first, second] },
    ],
  });
  await drafts.mergeLiveOperationReceipts(hash, [operationId]);
  const { editor } = await read();
  const current = attach(editor);
  await current.flush();
  expect(await drafts.get(hash)).toMatchObject(version);
  act(() => editor.getState().undo());
  await current.flush();
  const undone = await drafts.get(hash);
  expect(undone?.model.formEdits).toEqual(beforeBatch.formEdits);
  expect(undone?.model.overlays).toEqual([]);
  expect(undone?.completedLiveOperationIds).toContain(operationId);
  expect(undone?.history).toHaveLength(1);
});

test("suspending a restored tab keeps the saved copy quiet", async () => {
  const version = await save();
  const reader = await read();
  const parked = reader.suspend();
  const resumed = await read({ snapshot: parked });
  await attach(resumed.editor).flush();
  expect(await drafts.get(hash)).toMatchObject(version);
});

test("an edit left in a sleeping tab is not mistaken for the saved revision", async () => {
  await save();
  const reader = await read();
  reader.editor.getState().commit(later);
  const resumed = await read({ snapshot: reader.suspend() });
  await attach(resumed.editor).flush();
  expect((await drafts.get(hash))?.model.overlays[0]?.id).toBe("second");
});

test("a current tab resumes without claiming a newer writer's work", async () => {
  await save();
  const reader = await read();
  reader.editor.getState().commit(later);
  const before = attach(reader.editor);
  await before.flush();
  before.detach();
  const snapshot = reader.suspend();
  const newer = await save({ model: marked, lastTouched: Date.now() + 500 });
  const resumed = await read({ snapshot });
  const after = attach(resumed.editor);
  await after.flush();
  expect(resumed.editor.getState().model.overlays[0]?.id).toBe("second");
  expect(await drafts.get(hash)).toMatchObject(newer);
  act(() => resumed.editor.getState().undo());
  await expectConflict(after.flush);
  expect(await drafts.get(hash)).toMatchObject(newer);
});

test("Undo while detached survives suspension without bringing back the old mark", async () => {
  await save();
  const reader = await read();
  reader.editor.getState().undo();
  const resumed = await read({ snapshot: reader.suspend() });
  await attach(resumed.editor).flush();
  expect(await drafts.get(hash)).toBeUndefined();
});

test("an older sleeping tab still protects a different saved copy", async () => {
  await save();
  const reader = await read();
  reader.editor.getState().commit(later);
  const snapshot = reader.suspend();
  const legacy = { ...snapshot, draftState: undefined, draftVersion: undefined };
  const resumed = await read({ snapshot: legacy });
  expect(resumed.editor.getState().model.overlays[0]?.id).toBe("second");
  // An older session might contain an edited original with the saved mark
  // deliberately set aside. That choice must still protect the saved copy.
  const tab = resumed.suspend();
  expect(tab.draftState?.kind).toBe("deferred");
  expect((await drafts.get(hash))?.model.overlays[0]?.id).toBe("first");
});

test("waking an untouched restore does not recreate a deleted draft", async () => {
  await save();
  const reader = await read();
  const snapshot = reader.suspend();
  await drafts.remove(hash);
  const resumed = await read({ snapshot });
  const active = attach(resumed.editor);
  await active.flush();
  expect(await drafts.get(hash)).toBeUndefined();
  expect(resumed.editor.getState().model.overlays[0]?.id).toBe("first");
  act(() => resumed.editor.getState().commit(later));
  await active.flush();
  expect((await drafts.get(hash))?.model.overlays[0]?.id).toBe("second");
});

test("different saved history on an identical page stays protected", async () => {
  await save();
  const reader = await read();
  const snapshot = reader.suspend();
  const other = await save({ history: [original, later] });
  const resumed = await read({ snapshot });
  expect(resumed.suspend().draftState?.kind).toBe("deferred");
  expect(await drafts.get(hash)).toMatchObject(other);
});

test("a saved path cannot silence unpersisted edits in a different destination", async () => {
  await save({ id: draftIdForPayload(hash, path) });
  const reader = await read({ file: path });
  reader.editor.getState().commit(later);
  const controller = attach(reader.editor);
  await controller.flush();
  controller.detach();
  const resumed = await read({ file: handle, snapshot: reader.suspend() });
  await attach(resumed.editor).flush();
  expect((await drafts.get(draftIdForPayload(hash, handle)))?.model.overlays[0]?.id).toBe("second");
});

test("a late return from a save cannot swallow an edit made while detached", async () => {
  await save();
  const { editor } = await read();
  editor.getState().commit(later);
  const controller = attach(editor);
  const write = drafts.putIfCurrent;
  // Quota housekeeping can hold up the response after IndexedDB commits.
  drafts.putIfCurrent = async (incoming) => {
    const result = await write(incoming);
    controller.detach();
    editor.getState().commit({ overlays: [highlight("last")] });
    return result;
  };
  try {
    await controller.flush();
  } finally {
    drafts.putIfCurrent = write;
  }
  await attach(editor).flush();
  expect((await drafts.get(hash))?.model.overlays[0]?.id).toBe("last");
});
