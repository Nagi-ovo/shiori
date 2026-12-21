import { describe, expect, test } from "bun:test";
import { createPdfEditorStore } from "../editor/store/store";
import type { DocumentModel, PageModel } from "../pdf/model/types";
import {
  decideDraft,
  openOriginal,
  raiseDeferredDraft,
  type DraftDecisionPorts,
} from "./draftDecisions";
import type { PendingRestore, WorkspaceRuntimeTab } from "./types";
import { createWorkspaceStore } from "./workspaceStore";

const page = (id: string): PageModel => ({ id, sourceIndex: 0, rotation: 0, widthPt: 612, heightPt: 792 });
const original: DocumentModel = { pages: [page("p1")], overlays: [] };

const draft: PendingRestore = {
  phase: "ready",
  fileName: "paper.pdf",
  review: { version: { lastTouched: 1, revision: "first" }, logKey: null },
  hash: "h",
  draftId: "h|path:/docs/paper.pdf",
  lastTouched: 1,
  draftModelPages: [page("p1"), page("added")],
  draftModelOverlays: [],
  draftHistory: [],
  completedLiveOperationIds: [],
};

function setup(session: Partial<ReturnType<ReturnType<typeof createWorkspaceStore>["getState"]>["session"]>) {
  const tab: WorkspaceRuntimeTab = {
    id: "t", kind: "pdf", title: "paper.pdf", status: "loaded",
    size: 32, source: { type: "path", path: "/docs/paper.pdf" }, updatedAt: 1,
  };
  const store = createWorkspaceStore({ tabs: [tab], activeTabId: "t", folderPaths: [] });
  store.getState().setSession(session);
  const editor = createPdfEditorStore();
  editor.setState({ model: original });
  const removed: string[] = [];
  const ports: DraftDecisionPorts = {
    store,
    editor: () => editor,
    resolve: async ({ action, draft }) => {
      if (action === "discard") removed.push(draft.draftId);
      return { kind: "applied" };
    },
  };
  const pageIds = () => editor.getState().model.pages.map((p) => p.id);
  const tabNow = () => store.getState().tabs[0];
  return { store, editor, ports, removed, pageIds, tabNow };
}

describe("a draft set aside or in conflict", () => {
  test("restoring it loads the draft and settles the question", async () => {
    const { store, ports, pageIds, tabNow } = setup({ deferredDraft: draft });

    await decideDraft({ ...ports, draft, action: "recall" });

    expect(pageIds()).toEqual(["p1", "added"]);
    expect(store.getState().session).toMatchObject({ pendingRestore: null, deferredDraft: null });
    expect(tabNow()?.draftRestore).toBeUndefined();
  });

  test("discarding it deletes the draft and keeps the document as it is", async () => {
    const { store, ports, pageIds, removed } = setup({ pendingRestore: draft });

    await decideDraft({ ...ports, draft, action: "discard" });

    expect(removed).toEqual(["h|path:/docs/paper.pdf"]);
    expect(pageIds()).toEqual(["p1"]);
    expect(store.getState().session.pendingRestore).toBeNull();
  });

  // Esc is not a decision: the draft must survive and the question come back.
  test("dismissing the conflict sets the draft aside instead of deciding", async () => {
    const { store, ports, removed, tabNow } = setup({ pendingRestore: draft });

    await decideDraft({ ...ports, draft, action: "dismiss" });

    expect(removed).toEqual([]);
    expect(store.getState().session).toMatchObject({ pendingRestore: null, deferredDraft: draft });
    expect(tabNow()?.draftRestore).toEqual({ mode: "deferred", draft });
  });

  test("the first edit while a draft is set aside asks about it again", () => {
    const { store, tabNow } = setup({ deferredDraft: draft });

    raiseDeferredDraft(store, draft);

    expect(store.getState().session).toMatchObject({ pendingRestore: draft, deferredDraft: null });
    expect(tabNow()?.draftRestore).toEqual({ mode: "pending", draft });
  });
});

describe("while a saved version is being checked", () => {
  function start() {
    const context = setup({ deferredDraft: draft });
    const { store, ports } = context;
    raiseDeferredDraft(store, draft);
    let complete = () => {};
    const wait = new Promise<void>((resolve) => { complete = resolve; });
    const result = decideDraft({
      ...ports,
      draft,
      action: "restore",
      resolve: async () => {
        await wait;
        return { kind: "applied" };
      },
    });
    const finish = () => { complete(); return result; };
    return { ...context, finish };
  }

  test("a second tap, Escape and an old status action cannot change a pending decision", async () => {
    const { store, ports, finish, pageIds, removed, tabNow } = start();
    const busy = store.getState().session.pendingRestore;
    if (!busy) throw new Error("Lost the active choice");
    expect(busy.phase).toBe("checking");
    expect(tabNow()?.draftRestore?.draft.phase).toBe("ready");
    await decideDraft({ ...ports, draft, action: "discard" });
    await decideDraft({ ...ports, draft: busy, action: "dismiss" });
    await decideDraft({ ...ports, draft: busy, action: "discard" });
    await decideDraft({ ...ports, draft, action: "recall" });
    expect(removed).toEqual([]);
    expect(pageIds()).toEqual(["p1"]);
    expect(store.getState().session.pendingRestore).toBe(busy);
    await finish();
    expect(pageIds()).toEqual(["p1", "added"]);
    expect(store.getState().session.pendingRestore).toBeNull();
  });

  test("the same draft in a different tab cannot receive a late restore", async () => {
    const { store, finish, pageIds } = start();
    store.getState().setActiveTab("another");
    store.getState().setSession({ pendingRestore: draft });
    await finish();
    expect(pageIds()).toEqual(["p1"]);
    expect(store.getState().session.pendingRestore).toBe(draft);
  });

  test("a late restore never replaces a newer local edit", async () => {
    const { store, editor, finish } = start();
    editor.getState().insertBlankPage(null);
    const local = editor.getState().model;
    await finish();
    expect(editor.getState().model).toBe(local);
    expect(store.getState().session.pendingRestore?.phase).toBe("ready");
  });

  test("a prior status action cannot skip a decision or replace another draft", async () => {
    const { store, ports, pageIds, removed } = setup({ deferredDraft: draft });
    await decideDraft({ ...ports, draft, action: "discard" });
    raiseDeferredDraft(store, draft);
    await decideDraft({ ...ports, draft, action: "recall" });
    expect(store.getState().session.pendingRestore).toBe(draft);
    const another: PendingRestore = { ...draft, fileName: "other.pdf" };
    store.getState().setSession({ deferredDraft: another, pendingRestore: null });
    await decideDraft({ ...ports, draft, action: "recall" });
    expect(store.getState().session.deferredDraft).toBe(another);
    expect(removed).toEqual([]);
    expect(pageIds()).toEqual(["p1"]);
  });

  test("continuing after the saved copy disappeared keeps local work and resumes saving", async () => {
    const { store, ports, pageIds, tabNow } = setup({ pendingRestore: draft });
    await decideDraft({ ...ports, draft, action: "restore", resolve: async () => ({ kind: "missing" }) });
    const missing = store.getState().session.pendingRestore;
    if (!missing) throw new Error("Expected a message before returning to the document");
    expect(missing.phase).toBe("missing");
    await decideDraft({ ...ports, draft: missing, action: "restore" });
    expect(pageIds()).toEqual(["p1"]);
    await decideDraft({ ...ports, draft: missing, action: "dismiss" });
    expect(store.getState().session).toMatchObject({ pendingRestore: null, deferredDraft: null });
    expect(tabNow()?.draftRestore).toBeUndefined();
  });
});

describe("opening the original after a silent restore", () => {
  test("goes back to the document as opened and sets the draft aside", () => {
    const restored: DocumentModel = { pages: [page("p1"), page("added")], overlays: [] };
    const { store, editor, ports, pageIds } = setup({});
    editor.setState({ model: restored });
    const notice = { draft, originalModel: original, committedModel: restored };
    store.getState().setSession({ restoredDraft: notice });

    openOriginal({ ...ports, notice });

    expect(pageIds()).toEqual(["p1"]);
    expect(store.getState().session).toMatchObject({ restoredDraft: null, deferredDraft: draft });
  });

  test("does nothing once the restored document was edited", () => {
    const restored: DocumentModel = { pages: [page("p1"), page("added")], overlays: [] };
    const { store, editor, ports, pageIds } = setup({});
    const notice = { draft, originalModel: original, committedModel: restored };
    store.getState().setSession({ restoredDraft: notice });
    editor.setState({ model: { ...restored, pages: [...restored.pages, page("edit")] } });

    openOriginal({ ...ports, notice });

    expect(pageIds()).toEqual(["p1", "added", "edit"]);
    expect(store.getState().session.deferredDraft).toBeNull();
  });
});
