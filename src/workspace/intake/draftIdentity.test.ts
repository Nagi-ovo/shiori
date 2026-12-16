import "../../test/setupDom";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import Dexie from "dexie";
import {
  IDBKeyRange as FakeIDBKeyRange,
  indexedDB as fakeIndexedDB,
} from "fake-indexeddb";
import type { DocumentModel } from "../../pdf/model/types";
import type { PendingRestore, WorkspaceRuntimeTab } from "../types";
import type { WorkspaceStore } from "../workspaceStore";
import { decideDraft, openOriginal, raiseDeferredDraft } from "../draftDecisions";
import type { ColdLoadPorts } from "./coldLoad";
import { bytes, fakePorts, workspace } from "./testing";

Dexie.dependencies.indexedDB = fakeIndexedDB as unknown as IDBFactory;
Dexie.dependencies.IDBKeyRange = FakeIDBKeyRange as unknown as typeof IDBKeyRange;

const { default: drafts, __draftsTest } = await import("../../storage/drafts");
const { db } = await import("../../storage/draftsDb");
const { claimDraft } = await import("../../storage/draftClaim");
const { draftIdFor } = await import("../../storage/draftIdentity");
const { readOperationLog, writeOperationLog } = await import("../../storage/operationLog");
const { observedDraftVersion, rememberDraftVersion } = await import("../../storage/draftVersions");
const { sha256Hex } = await import("../../storage/hash");
const { coldLoadTab } = await import("./coldLoad");
const { resolvePdfDraft } = await import("./pdfRecovery");
const { openPdf } = await import("./openPdf");

/*
 * What a reader sees across sessions (storage-level cases live in
 * src/storage/draftIdentity.test.ts):
 * - the same bytes at two paths each restore their own draft after a restart;
 * - an older build's hash-only draft restores into the first path, once;
 * - a moved file finds the draft its dropped copy left, unless a tab of
 *   that copy is still open;
 * - a dropped (cache) source keeps reading and writing the bare hash;
 * - discarding a conflicting draft deletes that tab's draft, not the hash's,
 *   unless that hash draft is the one it restored.
 */

const PDF = bytes(1, 2, 3, 4);
const HASH = await sha256Hex(PDF);
const atA = draftIdFor(HASH, { type: "path", path: "/docs/paper.pdf" });
const atB = draftIdFor(HASH, { type: "path", path: "/docs/paper copy.pdf" });

function draftModel(note: string): DocumentModel {
  return {
    pages: [{ id: "p1", sourceIndex: 0, rotation: 0, widthPt: 612, heightPt: 792 }],
    overlays: [
      { type: "note", id: note, pageId: "p1", rect: { x: 1, y: 1, w: 24, h: 24 }, text: note, color: "#ffd84d" },
    ],
  };
}

const saveDraft = (id: string, note: string) =>
  drafts.put({
    id,
    fileName: "paper.pdf",
    fileSize: 4,
    pdfBytes: PDF,
    model: draftModel(note),
    lastTouched: 10,
  });

function realDraftPorts(store: WorkspaceStore) {
  const base = fakePorts(store, {
    drafts: {
      claim: (hash, id) => claimDraft(hash, id),
      get: (id) => drafts.get(id),
      getLiveOperationReceipts: (hash) => drafts.getLiveOperationReceipts(hash),
      mergeLiveOperationReceipts: (hash, ids) => drafts.mergeLiveOperationReceipts(hash, ids),
      readOperationLog,
    },
  });
  return base;
}

const notesIn = (base: ReturnType<typeof realDraftPorts>, tabId: string) =>
  base.editors.get(tabId)?.getState().model.overlays.map((overlay) => overlay.id);

const openAt = async (store: WorkspaceStore, path?: string) => {
  const base = realDraftPorts(store);
  await openPdf({ name: "paper.pdf", size: 4, bytes: PDF, path }, {}, base.ports);
  const tab = store.getState().tabs.at(-1)!;
  return { tab, notes: notesIn(base, tab.id) };
};

beforeEach(async () => {
  await __draftsTest.reset();
  localStorage.clear();
});
afterEach(async () => {
  await __draftsTest.reset();
  localStorage.clear();
});

describe("draft identity through open and restart", () => {
  test("two same-byte paths keep separate drafts across a restart", async () => {
    await saveDraft(atA, "edited-in-a");
    await saveDraft(atB, "edited-in-b");
    const saved = (id: string, path: string) =>
      ({
        id,
        kind: "pdf",
        title: "paper.pdf",
        size: 4,
        status: "unloaded",
        source: { type: "path", path },
      }) as WorkspaceRuntimeTab;
    const store = workspace(
      [saved("a", "/docs/paper.pdf"), saved("b", "/docs/paper copy.pdf")],
      "a",
    );
    const base = realDraftPorts(store);
    const ports: ColdLoadPorts = {
      ...base.ports,
      // The tab's saved source supplies the path, as readTabSource does.
      readTabSource: async (tab) => ({
        payload: {
          kind: "pdf",
          name: "paper.pdf",
          size: 4,
          bytes: PDF,
          path: tab.source.type === "path" ? tab.source.path : undefined,
        },
      }),
      readRuntimeSession: async () => null,
      storageRepaired: async () => {},
      credential: () => undefined,
      reportRestoreFailed: () => {},
    };

    await coldLoadTab("a", ports);
    store.getState().setActiveTab("b");
    await coldLoadTab("b", ports);

    expect(notesIn(base, "a")).toEqual(["edited-in-a"]);
    expect(notesIn(base, "b")).toEqual(["edited-in-b"]);
  });

  test("an older build's hash-only draft restores into the first path only", async () => {
    await saveDraft(HASH, "from-older-build");
    const store = workspace();
    expect((await openAt(store, "/docs/paper.pdf")).notes).toEqual(["from-older-build"]);
    expect((await openAt(store, "/docs/paper copy.pdf")).notes).toEqual([]);

    // The same path in a later session finds it again.
    expect((await openAt(workspace(), "/docs/paper.pdf")).notes).toEqual(["from-older-build"]);
  });

  test("a moved file recovers the draft its dropped copy left", async () => {
    const store = workspace();
    const dropped = await openAt(store);
    expect(dropped.tab.source.type).toBe("cache");
    await saveDraft(HASH, "made-on-the-drop");

    // While the dropped tab is open it keeps its draft.
    const { protectOpenDrafts } = await import("../../storage/draftProtection");
    const release = protectOpenDrafts(() => [HASH]);
    try {
      expect((await openAt(workspace(), "/moved/paper.pdf")).notes).toEqual([]);
    } finally {
      release();
    }
    expect((await openAt(workspace(), "/moved/paper.pdf")).notes).toEqual(["made-on-the-drop"]);
  });

  test("a dropped copy keeps reading and writing the bare hash", async () => {
    await saveDraft(HASH, "dropped");
    expect((await openAt(workspace())).notes).toEqual(["dropped"]);
    expect(await drafts.get(HASH)).toBeTruthy();
  });
});

// The choice shown before a second writer saves must not authorize a later
// deletion or restoration. Exercise the same operation log and IndexedDB
// transactions as the browser, including logs without a corresponding row.
async function askAboutDraft({
  draftId = atA,
  ownSave = false,
}: { draftId?: string; ownSave?: boolean } = {}) {
  const store = workspace();
  const base = realDraftPorts(store);
  // Only the failed-claim case reads a different row in place.
  if (draftId !== atA) base.ports.drafts.claim = async () => draftId;
  await openPdf({ name: "paper.pdf", size: 4, bytes: PDF, path: "/docs/paper.pdf" }, {}, base.ports);
  const tab = store.getState().tabs[0];
  if (!tab) throw new Error("Missing document");
  const editor = base.editors.get(tab.id);
  if (!editor) throw new Error("Missing editor");
  const opened = editor.getState().opened;
  if (!opened) throw new Error("Missing open document");
  if (ownSave) rememberDraftVersion({ doc: opened.doc, version: await saveDraft(draftId, "first") });

  const context = { store, editor: () => editor, resolve: resolvePdfDraft };
  const notice = store.getState().session.restoredDraft;
  if (!notice) throw new Error("Expected automatic restore");
  openOriginal({ ...context, notice });
  const deferred = store.getState().session.deferredDraft;
  if (!deferred) throw new Error("Expected saved draft");
  editor.getState().insertBlankPage(null);
  const local = editor.getState().model;
  raiseDeferredDraft(store, deferred);
  const pending = () => store.getState().session.pendingRestore;
  const respond = async (action: "restore" | "discard", choice?: PendingRestore) => {
    const draft = choice ?? pending();
    if (!draft) throw new Error("Expected active choice");
    await decideDraft({ ...context, draft, action });
  };
  const review = async () => {
    const draft = pending();
    if (!draft) throw new Error("Expected an updated decision");
    await decideDraft({ ...context, draft, action: "review" });
  };
  return { editor, local, pending, respond, review, store, opened };
}

describe("acting on a draft from an earlier visit", () => {
  for (const action of ["restore", "discard"] satisfies Array<"restore" | "discard">) {
    test(action + " needs a fresh decision after a same-time save in another window", async () => {
      const first = await saveDraft(atA, "first");
      const { editor, local, pending, respond, review, store, opened } = await askAboutDraft();
      const previous = pending();
      if (!previous) throw new Error("Missing first draft");
      const later = await saveDraft(atA, "second");
      expect(later.lastTouched).toBe(first.lastTouched);
      expect(later.revision).not.toEqual(first.revision);
      await respond(action);
      expect((await drafts.get(atA))?.revision ?? null).toBe(later.revision);
      expect(editor.getState().model).toBe(local);
      expect(pending()?.draftModelOverlays[0]?.id).toBe("second");
      expect(store.getState().tabs[0]?.draftRestore?.draft ?? null).toBe(pending());
      expect(observedDraftVersion(opened)?.revision).toBe(first.revision);

      // Replaying either stale button must not decide the refreshed prompt.
      await respond("discard", previous);
      expect((await drafts.get(atA))?.revision ?? null).toBe(later.revision);
      await respond("restore");
      expect(editor.getState().model).toBe(local);
      await review();
      await respond("restore");
      expect(pending()).toBeNull();
      expect(editor.getState().model.overlays[0]?.id).toBe("second");
      expect(observedDraftVersion(opened)).toEqual(later);
    });
  }

  test("a second confirmed discard only removes the reviewed path and preserves receipts", async () => {
    await saveDraft(atA, "first");
    await saveDraft(atB, "other path");
    const receipt = "a".repeat(64);
    await drafts.putLiveOperationReceipt(HASH, receipt);
    const { editor, local, respond, pending, review, opened } = await askAboutDraft();
    await saveDraft(atA, "later");
    await respond("discard");
    expect(pending()?.draftModelOverlays[0]?.id).toBe("later");
    await review();
    await respond("discard");
    expect(await drafts.get(atA)).toBeUndefined();
    expect((await drafts.get(atB))?.model.overlays[0]?.id).toBe("other path");
    expect(await drafts.getLiveOperationReceipts(HASH)).toEqual([receipt]);
    expect(pending()).toBeNull();
    expect(editor.getState().model).toBe(local);
    expect(observedDraftVersion(opened)).toBeNull();
  });

  test("a revisioned draft replacing an older unversioned save must be reviewed", async () => {
    await __draftsTest.putLegacyRow({
      id: atA, fileName: "paper.pdf", fileSize: PDF.length, pdfBytes: PDF,
      createdAt: 1, lastTouched: 10, model: draftModel("older"), history: [],
      completedLiveOperationIds: [],
    });
    const { editor, local, respond, pending, review } = await askAboutDraft();
    await saveDraft(atA, "first writer");
    await respond("discard");
    expect(pending()?.draftModelOverlays[0]?.id).toBe("first writer");
    await review();
    await saveDraft(atA, "second writer");
    await respond("restore");
    expect(pending()?.draftModelOverlays[0]?.id).toBe("second writer");
    expect(editor.getState().model).toBe(local);
    await review();
    await respond("restore");
    expect(editor.getState().model.overlays[0]?.id).toBe("second writer");
  });

  test("a new compatible crash log survives an old confirmation and can be restored", async () => {
    const base = await saveDraft(atA, "first");
    const { respond, pending, review, editor, local } = await askAboutDraft();
    expect(writeOperationLog(atA, draftModel("log"), 21, base)).toBe("written");
    await respond("discard");
    expect(readOperationLog(atA)?.model.overlays[0]?.id).toBe("log");
    expect((await drafts.get(atA))?.revision ?? null).toBe(base.revision);
    expect(editor.getState().model).toBe(local);
    expect(pending()?.draftModelOverlays[0]?.id).toBe("log");
    await review();
    await respond("restore");
    expect(editor.getState().model.overlays[0]?.id).toBe("log");
    editor.getState().undo();
    expect(editor.getState().model.overlays[0]?.id).toBe("first");
  });

  test("a log-only draft is protected even if its replacement has the same timestamp", async () => {
    expect(writeOperationLog(atA, draftModel("crash"), 1, null)).toBe("written");
    const { respond, pending, review } = await askAboutDraft();
    expect(writeOperationLog(atA, draftModel("later"), 1, null)).toBe("written");
    await respond("discard");
    expect(readOperationLog(atA)?.model.overlays[0]?.id).toBe("later");
    expect(pending()?.draftModelOverlays[0]?.id).toBe("later");
    await review();
    await respond("discard");
    expect(readOperationLog(atA)).toBeNull();
    expect(pending()).toBeNull();
  });

  test("a recovery log written during the delete survives transaction completion", async () => {
    const version = await saveDraft(atA, "old");
    const { respond, pending, editor, local } = await askAboutDraft();
    const saveAfterRead = () => { writeOperationLog(atA, draftModel("in flight"), 21, version); };
    db.draftModels.hook("deleting", saveAfterRead);
    try {
      await respond("discard");
    } finally {
      db.draftModels.hook("deleting").unsubscribe(saveAfterRead);
    }
    expect(readOperationLog(atA)?.model.overlays[0]?.id).toBe("in flight");
    expect(pending()?.draftModelOverlays[0]?.id).toBe("in flight");
    expect(editor.getState().model).toBe(local);
  });

  test("a failed removal keeps both copies and can be tried again", async () => {
    await saveDraft(atA, "saved");
    const { respond, pending, review, editor, local } = await askAboutDraft();
    const failDelete = () => { throw new Error("Storage unavailable"); };
    db.draftModels.hook("deleting", failDelete);
    try {
      await respond("discard");
    } finally {
      db.draftModels.hook("deleting").unsubscribe(failDelete);
    }
    expect((await drafts.get(atA))?.model.overlays[0]?.id).toBe("saved");
    expect(pending()?.draftModelOverlays[0]?.id).toBe("saved");
    expect(editor.getState().model).toBe(local);
    expect(pending()?.phase).toBe("failed");
    await review();
    await respond("discard");
    expect(await drafts.get(atA)).toBeUndefined();
    expect(pending()).toBeNull();
  });

  test("a deleted saved draft cannot be restored over the current editor", async () => {
    await saveDraft(atA, "first");
    const { respond, editor, local, pending } = await askAboutDraft();
    await drafts.remove(atA);
    await respond("restore");
    expect(editor.getState().model).toBe(local);
    expect(await drafts.get(atA)).toBeUndefined();
    expect(pending()?.phase).toBe("missing");
  });

  test("a discard after deletion elsewhere simply keeps the local edit", async () => {
    await saveDraft(atA, "first");
    const { respond, editor, local, pending, opened } = await askAboutDraft();
    await drafts.remove(atA);
    await respond("discard");
    expect(pending()).toBeNull();
    expect(editor.getState().model).toBe(local);
    expect(observedDraftVersion(opened)).toBeNull();
  });

  test("the window's own automatic save does not require a second discard", async () => {
    await saveDraft(atA, "first");
    const { respond, pending, editor, local } = await askAboutDraft({ ownSave: true });
    await respond("discard");
    expect(pending()).toBeNull();
    expect(editor.getState().model).toBe(local);
    expect(await drafts.get(atA)).toBeUndefined();
  });

  test("an unclaimed draft is discarded by its actual ID only", async () => {
    await saveDraft(HASH, "unclaimed");
    const { respond, pending } = await askAboutDraft({ draftId: HASH });
    await saveDraft(atA, "new path owner");
    await respond("discard");
    expect(await drafts.get(HASH)).toBeUndefined();
    expect((await drafts.get(atA))?.model.overlays[0]?.id).toBe("new path owner");
    expect(pending()).toBeNull();
  });
});
