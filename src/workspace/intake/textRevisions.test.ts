import "../../test/buildGlobals";
import "../../test/setupDom";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { recordTextRecent } from "../../App/textRecents";
import type { DocumentSource, TextDocumentKind } from "../../documents/types";
import { getRecent, recordRecent, type RecentEntry } from "../../editor/recentDocs";
import { sha256Hex } from "../../storage/hash";
import { loadWorkspaceState, saveWorkspaceState } from "../../storage/workspace";
import { metaFromRuntimeTab } from "../appWorkspace";
import { documentSourcePayloadFields, publishTextRecent } from "../tabSources";
import type { WorkspaceRuntimeTab } from "../types";
import { openDocument } from "./openDocument";
import { fakePorts, workspace } from "./testing";

const handle = { type: "webFileHandle", id: "meeting" } satisfies DocumentSource;
const path = { type: "path", path: "/minutes/note.html" } satisfies DocumentSource;
const original = "Review on Tuesday";
const left = "Review on Wednesday";
const right = "Bring the drawings";
const encode = (text: string) => new TextEncoder().encode(text);

async function editor({
  source = handle,
  kind = "markdown",
  text = original,
  copy,
  unsaved = true,
}: {
  source?: DocumentSource;
  kind?: TextDocumentKind;
  text?: string;
  copy?: string;
  unsaved?: boolean;
} = {}) {
  const tab: WorkspaceRuntimeTab = {
    id: "note",
    kind,
    title: kind === "markdown" ? "Meeting.md" : "note.html",
    size: encode(text).length,
    source,
    hash: await sha256Hex(encode(text)),
    sourceHash: await sha256Hex(encode(original)),
    workingCopyCacheId: copy,
    textDirty: Boolean(copy) && unsaved,
    status: "loaded",
    updatedAt: 1,
    text,
  };
  const store = workspace([tab], tab.id);
  const current = () => {
    const [result] = store.getState().tabs;
    if (!result) throw new Error("Missing editor");
    return result;
  };
  const change = async ({ id, value }: { id: string; value: string }) => {
    const hash = await sha256Hex(encode(value));
    store.getState().updateTab(tab.id, (entry) => ({
      ...entry, text: value, size: encode(value).length, textDirty: true,
      workingCopyCacheId: id, hash,
    }));
  };
  return {
    current, store, change,
    close: () => recordTextRecent(current()),
    visit: () => publishTextRecent({ store, tab: current(), record: recordTextRecent }),
  };
}

function reader(tabs: WorkspaceRuntimeTab[] = []) {
  const store = workspace(tabs);
  const { ports } = fakePorts(store);
  ports.recents.list = getRecent;
  ports.recents.recordText = recordTextRecent;
  const open = async ({ file, text }: { file: RecentEntry; text: string }) => {
    await openDocument({
      name: file.name, size: encode(text).length, bytes: encode(text), kind: "markdown",
      path: file.path, webFileHandleId: file.webFileHandleId, cacheId: file.cacheId,
    }, {}, ports);
    const { tabs, activeTabId } = store.getState();
    const active = tabs.find((candidate) => candidate.id === activeTabId);
    if (!active) throw new Error("No active document");
    return active;
  };
  return { open, tabs: () => store.getState().tabs };
}

function saved(id: string) {
  const row = getRecent().find((entry) => entry.cacheId === id);
  if (!row) throw new Error(`Missing saved copy ${id}`);
  return row;
}

describe("independent windows editing the same file", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => localStorage.clear());

  for (const options of [
    { source: handle, kind: "markdown" },
    { source: path, kind: "html" },
  ] satisfies { source: DocumentSource; kind: TextDocumentKind }[]) {
    test(`an untouched ${options.kind} tab cannot hide another editor's changes`, async () => {
      const old = await editor({
        ...options, copy: options.kind === "html" ? "previous" : undefined, unsaved: false,
      });
      const changed = await editor({ ...options, text: left, copy: "alice" });
      expect(changed.close()).toBe(true);
      expect(old.visit()).toBe(true);
      expect(getRecent().map((row) => row.cacheId)).toEqual(["alice"]);
      expect(old.close()).toBe(true);
      expect(saved("alice")).toMatchObject({
        ...documentSourcePayloadFields(options.source), textDirty: true,
      });
    });

    test(`keep separate ${options.kind} edits and update just the newer local copy`, async () => {
      const first = await editor({ ...options, text: left, copy: "alice" });
      const other = await editor({ ...options, text: right, copy: "bob" });
      expect(first.close()).toBe(true);
      expect(other.visit()).toBe(true);
      expect(other.visit()).toBe(true);
      expect(getRecent().map((entry) => entry.cacheId).sort()).toEqual(["alice", "bob"]);
      expect(saved("alice")).toMatchObject(documentSourcePayloadFields(options.source));
      expect(saved("bob").path).toBeUndefined();
      expect(saved("bob").webFileHandleId).toBeUndefined();
      expect(saved("bob").sourceHash).toBeUndefined();
      await other.change({ id: "revision", value: "Bring two copies" });
      expect(other.close()).toBe(true);
      for (let i = 0; i < 10; i++) {
        recordRecent({ name: "File.pdf", size: 12, pages: 1, cacheId: `file-${i}` });
      }
      const edits = getRecent().filter((row) => row.textDirty);
      expect(edits.map((row) => row.cacheId).sort()).toEqual(["alice", "revision"]);
      expect(saved("revision").hash).toBe(await sha256Hex(encode("Bring two copies")));
    });
  }

  test("an older file cannot silently retire a legacy working copy", async () => {
    recordRecent({
      name: "Meeting.md", size: 20, pages: 0, kind: "markdown", cacheId: "old",
      webFileHandleId: handle.id,
    });
    expect((await editor()).close()).toBe(true);
    expect(getRecent().map((entry) => entry.cacheId)).toEqual(["old"]);
  });

  test("a second editor can advance its own branch without displacing the first editor", async () => {
    const a = await editor({ text: left, copy: "start" });
    const b = await editor({ text: left, copy: "start" });
    a.visit();
    b.visit();
    await a.change({ id: "first", value: "Change A" });
    expect(a.visit()).toBe(true);
    await b.change({ id: "second", value: "Change B" });
    expect(b.visit()).toBe(true);
    await a.change({ id: "third", value: "Later A" });
    expect(a.close()).toBe(true);
    expect(getRecent().map((row) => row.cacheId).sort()).toEqual(["second", "third"]);
    expect(saved("third").webFileHandleId).toBe(handle.id);
    expect(saved("second").webFileHandleId).toBeUndefined();
  });

  test("a separately saved file does not displace an unrelated local edit", async () => {
    const a = await editor({ text: left, copy: "alice" });
    const b = await editor({ text: right, copy: "bob", unsaved: false });
    a.close();
    expect(b.close()).toBe(true);
    expect(saved("alice").textDirty).toBe(true);
    expect(saved("bob").textDirty).toBe(false);
    expect(saved("bob").webFileHandleId).toBeUndefined();
  });

  test("selecting an edition over a stale tab opens that text and reuses it on a second visit", async () => {
    const old = await editor();
    const changed = await editor({ text: left, copy: "alice" });
    expect(changed.close()).toBe(true);
    const view = reader([old.current()]);
    const file = saved("alice");
    const opened = await view.open({ file, text: left });
    expect(opened).toMatchObject({
      text: left, source: handle, textDirty: true, sourceHash: changed.current().sourceHash,
    });
    expect(opened.id).not.toBe(old.current().id);
    expect((await view.open({ file, text: left })).id).toBe(opened.id);
    expect(view.tabs().map((tab) => tab.text)).toEqual([original, left]);
  });

  test("an explicit local copy cannot borrow its sibling's right to overwrite the file", async () => {
    const first = await editor({ text: left, copy: "alice" });
    const other = await editor({ text: right, copy: "bob" });
    first.close();
    other.visit();
    const file = saved("bob");
    const previous = reader([other.current()]);
    expect((await previous.open({ file, text: right })).id).toBe(other.current().id);
    expect(previous.tabs()).toHaveLength(1);
    const view = reader();
    const local = await view.open({ file, text: right });
    expect(local).toMatchObject({ text: right, source: { type: "cache", id: "bob" }, textDirty: true });
    expect(local.sourceHash).toBeUndefined();
    const linked = await view.open({ file: saved("alice"), text: left });
    expect(linked).toMatchObject({ source: handle, textDirty: true, text: left });
    expect(view.tabs()).toHaveLength(2);
  });

  test("ordinary edits advance a single linked version through Home and a cold restore", async () => {
    const inUse = await editor({ text: left, copy: "alice" });
    expect(inUse.visit()).toBe(true);
    await inUse.change({ id: "revision", value: right });
    expect(inUse.visit()).toBe(true);
    expect(getRecent().map((row) => row.cacheId)).toEqual(["revision"]);
    await inUse.change({ id: "pending", value: "Bring two copies" });
    const metadata = metaFromRuntimeTab(inUse.current());
    saveWorkspaceState({ version: 1, tabs: [metadata], activeTabId: metadata.id });
    const [loaded] = loadWorkspaceState().tabs;
    if (!loaded) throw new Error("Missing restored editor");
    const store = workspace([{ ...loaded, status: "loading" }], loaded.id);
    const { ports } = fakePorts(store);
    ports.recents.recordText = recordTextRecent;
    await openDocument({
      name: loaded.title, kind: "markdown", size: loaded.size, bytes: encode("Bring two copies"),
      webFileHandleId: handle.id, cacheId: "pending",
    }, { tabId: loaded.id, workingCopyCacheId: "pending", skipDuplicateCheck: true }, ports);
    expect(getRecent().map((row) => row.cacheId)).toEqual(["pending"]);
    expect(saved("pending")).toMatchObject({ webFileHandleId: handle.id, textDirty: true });
  });

  test("a failed write retains the previous edit and the same tab can retry", async () => {
    const inUse = await editor({ text: left, copy: "alice" });
    expect(inUse.visit()).toBe(true);
    await inUse.change({ id: "retry", value: right });
    const key = "shiori:recent:v1";
    const before = localStorage.getItem(key);
    const storage = globalThis.localStorage;
    try {
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: {
          getItem: (key: string) => storage.getItem(key),
          setItem: () => { throw new DOMException("Denied", "SecurityError"); },
        },
      });
      expect(inUse.visit()).toBe(false);
    } finally {
      Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });
    }
    expect(localStorage.getItem(key)).toBe(before);
    expect(inUse.close()).toBe(true);
    expect(getRecent().map((row) => row.cacheId)).toEqual(["retry"]);
    expect(saved("retry").webFileHandleId).toBe(handle.id);
  });
});
