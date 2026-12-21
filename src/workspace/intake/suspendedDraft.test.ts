import "../../test/buildGlobals";
import { afterEach, expect, test } from "bun:test";
import { exportSnapshotKey } from "../../editor/export/exportStatus";
import { createPdfEditorStore } from "../../editor/store/store";
import { clearTabEditorStores, registerTabEditorStore } from "../../editor/store/tabStoreRegistry";
import type { DocumentModel, PageModel } from "../../pdf/model/types";
import { draftIdForPayload } from "../../storage/draftIdentity";
import { observedDraftVersion } from "../../storage/draftVersions";
import type { Draft } from "../../storage/drafts";
import { sha256Hex } from "../../storage/hash";
import type { OperationLogEntry } from "../../storage/operationLog";
import { captureSuspendedPdfSnapshot, type SuspendedPdfSnapshot } from "../../storage/runtimeSessions";
import { metaFromRuntimeTab } from "../appWorkspace";
import { decideDraft, openOriginal, raiseDeferredDraft, type DraftDecisionPorts } from "../draftDecisions";
import { createPdfRuntime, PDF_RESIDENT_LIMIT } from "../pdfRuntime";
import { openPdf } from "./openPdf";
import { fakePorts, pdf, workspace } from "./testing";
import type { PdfOpenInput } from "./types";

// A real eviction has to preserve both the in-progress copy and the choice
// protecting a different saved draft. Restart drops every runtime-only tab
// field. The saved row or its operation log can change before the tab wakes.
const report = pdf("report.pdf");
const hash = await sha256Hex(report.bytes);
const sourceId = draftIdForPayload(hash, report);

function saved(id: string): Draft {
  const page: PageModel = { id, sourceIndex: 0, widthPt: 612, heightPt: 792, rotation: 0 };
  return {
    id: sourceId,
    fileName: report.name,
    fileSize: report.size,
    pdfBytes: report.bytes,
    model: { pages: [page], overlays: [] },
    history: [{ pages: [{ ...page, id: "earlier" }], overlays: [] }],
    completedLiveOperationIds: ["receipt"],
    createdAt: 1,
    revision: id,
    lastTouched: 5,
  };
}

function modelPage(model: DocumentModel) {
  const [page] = model.pages;
  if (!page) throw new Error("The report has no page");
  return page;
}

afterEach(clearTabEditorStores);

const resolve: DraftDecisionPorts["resolve"] = async () => ({ kind: "applied" });

async function park({
  choice,
  input = report,
  rowId = draftIdForPayload(hash, input),
}: {
  choice: "restored" | "original" | "edited" | "pending" | "deferred" | "accepted";
  input?: PdfOpenInput;
  rowId?: string;
}) {
  const store = workspace();
  const { ports, editors } = fakePorts(store);
  const rows = new Map([[rowId, { ...saved("saved"), id: rowId }]]);
  const logs = new Map<string, OperationLogEntry>();
  ports.drafts.claim = async () => rowId;
  ports.drafts.get = async (id) => rows.get(id);
  ports.drafts.readOperationLog = (id) => logs.get(id) ?? null;
  await openPdf(input, {}, ports);
  const tab = store.getState().tabs[0];
  if (!tab) throw new Error("Missing report");
  const editor = editors.get(tab.id);
  if (!editor) throw new Error("Missing editor");
  const actions = { store, editor: () => editor, resolve };
  if (choice === "edited") editor.getState().insertBlankPage(null);
  else if (choice !== "restored") {
    const notice = store.getState().session.restoredDraft;
    if (!notice) throw new Error("Missing saved draft");
    openOriginal({ ...actions, notice });
    if (choice !== "original") {
      const draft = store.getState().session.deferredDraft;
      if (!draft) throw new Error("Missing set-aside draft");
      editor.getState().insertBlankPage(null);
      raiseDeferredDraft(store, draft);
      if (choice === "deferred") await decideDraft({ ...actions, draft, action: "dismiss" });
      if (choice === "accepted") await decideDraft({ ...actions, draft, action: "restore" });
    }
  }
  const before = editor.getState().model;
  const legacy = captureSuspendedPdfSnapshot(editor);
  const snapshots: SuspendedPdfSnapshot[] = [];
  const runtime = createPdfRuntime({
    store,
    engine: ports.engine,
    sessions: {
      put: async ({ snapshot }) => { snapshots.push(structuredClone(snapshot)); },
      remove: async () => {},
      rememberCredential: () => {},
    },
    previews: { capture: () => null, put: async () => {}, remove: async () => {} },
    activeEditor: () => editor,
    flushDraft: async () => {},
    onFlushFailed: () => {},
  });
  store.getState().setActiveTab(null);
  registerTabEditorStore(tab.id, editor);
  for (let i = 1; i < PDF_RESIDENT_LIMIT; i++) {
    registerTabEditorStore("another-" + i, createPdfEditorStore());
  }
  await runtime.reserve("next", () => { throw new Error("Could not park report"); });
  const [snapshot] = snapshots;
  const parked = store.getState().tabs[0];
  if (!snapshot || parked?.status !== "suspended") throw new Error("Report still resident");
  const meta = metaFromRuntimeTab(parked);

  async function reopen({
    record = snapshot,
    foreground = true,
    file = input,
  }: { record?: SuspendedPdfSnapshot; foreground?: boolean; file?: PdfOpenInput } = {}) {
    const reloaded = workspace([{ ...meta, status: "unloaded" }], meta.id);
    const next = fakePorts(reloaded, { drafts: ports.drafts });
    const removed: string[] = [];
    next.ports.runtime.removeSession = async (id) => {
      removed.push(id);
      // The request still owned the screen at admission. The reader left
      // during cleanup, when the editor had already been reconstructed.
      if (!foreground) reloaded.getState().setActiveTab(null);
    };
    await openPdf(file, {
      tabId: meta.id,
      runtimeSnapshot: record,
      skipDuplicateCheck: true,
      shouldActivate: () => reloaded.getState().activeTabId === meta.id,
    }, next.ports);
    return { store: reloaded, editor: next.editors.get(meta.id), removed };
  }
  return { before, rows, logs, reopen, legacy, snapshot, drafts: ports.drafts };
}

test("returning after Escape keeps the saved draft separate from local work and Undo", async () => {
  const { before, reopen } = await park({ choice: "deferred" });
  const { store, editor } = await reopen();
  if (!editor) throw new Error("Missing report");
  expect(editor.getState().model).toEqual(before);
  expect(store.getState().session.deferredDraft?.draftId).toBe(sourceId);
  expect(store.getState().session.pendingRestore).toBeNull();
  expect(store.getState().session.restoredDraft).toBeNull();
  editor.getState().undo();
  expect(editor.getState().model.pages).toHaveLength(2);
  const draft = store.getState().session.deferredDraft;
  if (!draft) throw new Error("Missing deferred draft");
  const actions = { store, editor: () => editor, resolve, draft };
  await decideDraft({ ...actions, action: "recall" });
  expect(store.getState().session.pendingRestore).toBe(draft);
  expect(editor.getState().model.pages).toHaveLength(2);
  await decideDraft({ ...actions, action: "restore" });
  expect(modelPage(editor.getState().model).id).toBe("saved");
  editor.getState().undo();
  expect(modelPage(editor.getState().model).id).toBe("earlier");
  expect(editor.getState().completedLiveOperationIds).toContain("receipt");
});

test("even the unedited original still needs consent on the next edit", async () => {
  const { before, reopen } = await park({ choice: "original" });
  const { store, editor } = await reopen();
  expect(editor?.getState().model).toEqual(before);
  expect(store.getState().session.deferredDraft?.draftModelPages[0]?.id).toBe("saved");
  expect(store.getState().tabs[0]?.draftRestore?.mode).toBe("deferred");
});

test("a pending decision stays on the tab when the reader moves on during load", async () => {
  const { reopen } = await park({ choice: "pending" });
  const { store, editor } = await reopen({ foreground: false });
  expect(editor?.getState().model.pages).toHaveLength(3);
  expect(store.getState().activeTabId).toBeNull();
  expect(store.getState().session.pendingRestore).toBeNull();
  expect(store.getState().tabs[0]?.draftRestore?.mode).toBe("pending");
  const active = await reopen();
  expect(active.store.getState().session.pendingRestore?.draftId).toBe(sourceId);
});

test("an untouched restore still offers the original, with a clean export baseline", async () => {
  const { reopen } = await park({ choice: "restored" });
  const { store, editor } = await reopen();
  if (!editor) throw new Error("Missing report");
  expect(store.getState().session.restoredDraft?.committedModel).toBe(editor.getState().model);
  const notice = store.getState().session.restoredDraft;
  if (!notice) throw new Error("Missing recovered draft");
  openOriginal({ store, editor: () => editor, notice });
  expect(editor.getState().model.pages).toHaveLength(2);
  expect(store.getState().session.exportBaselineSnapshot).toBe(exportSnapshotKey(editor.getState().model));
  expect(store.getState().session.deferredDraft?.draftId).toBe(sourceId);
});

for (const choice of ["edited", "accepted"] satisfies Array<"edited" | "accepted">) {
  test(choice + " work never brings back a stale offer to open the original", async () => {
    const { before, reopen } = await park({ choice });
    const { store, editor } = await reopen();
    expect(editor?.getState().model).toEqual(before);
    expect(store.getState().session).toMatchObject({
      restoredDraft: null, pendingRestore: null, deferredDraft: null,
    });
  });
}

test("a newer draft at the same time stays protected and is the one offered", async () => {
  const { rows, reopen, before } = await park({ choice: "deferred" });
  rows.set(sourceId, saved("elsewhere"));
  const { store, editor } = await reopen();
  expect(editor?.getState().model).toEqual(before);
  expect(store.getState().session.deferredDraft?.draftModelPages[0]?.id).toBe("elsewhere");
  expect(observedDraftVersion(editor?.getState().opened ?? null)?.revision).toBe("elsewhere");
});

test("a deliberately cleared draft does not reappear or grant permission over a later row", async () => {
  const { rows, reopen } = await park({ choice: "deferred" });
  rows.clear();
  const { store, editor } = await reopen();
  if (!editor) throw new Error("Missing report");
  expect(store.getState().session.deferredDraft).toBeNull();
  expect(observedDraftVersion(editor.getState().opened)).toBeNull();
});

test("an untouched restore becomes protected when a different revision arrives", async () => {
  const { rows, reopen, before } = await park({ choice: "restored" });
  rows.set(sourceId, { ...saved("revised"), completedLiveOperationIds: ["new-receipt"] });
  const { store, editor } = await reopen();
  expect(editor?.getState().model).toEqual(before);
  expect(store.getState().session.restoredDraft).toBeNull();
  expect(store.getState().session.deferredDraft?.draftModelPages[0]?.id).toBe("revised");
  expect(editor?.getState().completedLiveOperationIds).toEqual(new Set(["receipt", "new-receipt"]));
});

test("a matching draft at a different path is independent, even with identical bytes", async () => {
  const { rows, reopen } = await park({ choice: "pending" });
  const file = { ...report, path: "/elsewhere/report.pdf" };
  const otherId = draftIdForPayload(hash, file);
  rows.set(otherId, { ...saved("second"), id: otherId });
  const { store } = await reopen({ file });
  expect(store.getState().session.pendingRestore).toBeNull();
  expect(store.getState().session.deferredDraft?.draftModelPages[0]?.id).toBe("second");
});

test("a previously claimed hash-only log stays attached to the same file handle", async () => {
  const input = { ...report, path: undefined, webFileHandleId: "first" };
  const { rows, logs, reopen } = await park({ choice: "deferred", input, rowId: hash });
  rows.clear();
  logs.set(hash, { version: 1, id: hash, model: saved("log").model, lastTouched: 10 });
  const active = await reopen();
  expect(active.store.getState().session.deferredDraft).toMatchObject({
    draftId: hash, draftModelPages: [{ id: "log" }],
  });
  const other = await reopen({ file: { ...input, webFileHandleId: "second" } });
  expect(other.store.getState().session.deferredDraft?.draftId).not.toBe(hash);
});

test("a legacy session cannot silently replace a different saved model", async () => {
  const { legacy, reopen } = await park({ choice: "deferred" });
  const { store } = await reopen({ record: legacy });
  expect(store.getState().session.deferredDraft?.draftId).toBe(sourceId);
});

test("a failed draft read leaves the parked session available for retry", async () => {
  const { drafts, reopen } = await park({ choice: "deferred" });
  drafts.get = async () => { throw new Error("storage offline"); };
  const { editor, removed } = await reopen();
  expect(removed).toEqual([]);
  expect(editor).toBeUndefined();
});
