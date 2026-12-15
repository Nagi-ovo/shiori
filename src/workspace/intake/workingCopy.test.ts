import "../../test/buildGlobals";
import "../../test/setupDom";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { recordTextRecent } from "../../App/textRecents";
import type { DocumentSource, TextDocumentKind } from "../../documents/types";
import { getRecent, recordRecent } from "../../editor/recentDocs";
import { sha256Hex } from "../../storage/hash";
import { loadWorkspaceState, saveWorkspaceState } from "../../storage/workspace";
import { metaFromRuntimeTab } from "../appWorkspace";
import { documentSourcePayloadFields } from "../tabSources";
import type { WorkspaceRuntimeTab } from "../types";
import { openDocument } from "./openDocument";
import { fakePorts, workspace } from "./testing";

const recentKey = "shiori:recent:v1";
const original = "# Original notes";
const edited = "# My changes";
const external = "# Edited by someone else";
const encode = (text: string) => new TextEncoder().encode(text);
const digest = (text: string) => sha256Hex(encode(text));
const web = { type: "webFileHandle", id: "meeting" } satisfies DocumentSource;
const path = { type: "path", path: "/legal/notes.md" } satisfies DocumentSource;

async function closeNote({
  source = web,
  kind = "markdown",
  text = edited,
  dirty = true,
  base = original,
}: {
  source?: DocumentSource;
  kind?: TextDocumentKind;
  text?: string;
  dirty?: boolean;
  base?: string | null;
} = {}) {
  const tab: WorkspaceRuntimeTab = {
    id: "open",
    title: kind === "markdown" ? "notes.md" : "notes.html",
    kind,
    source,
    workingCopyCacheId: "edit",
    text,
    textDirty: dirty,
    size: encode(text).length,
    hash: await digest(text),
    sourceHash: base === null ? undefined : await digest(base),
    status: "loaded",
    updatedAt: 1,
  };
  expect(recordTextRecent(tab)).toBe(true);
  return tab;
}

// Exercise intake with the same bytes a request for the file or the local
// copy returns. The actual recent index and tab metadata cross storage.
async function openNote({
  source = web,
  kind = "markdown",
  copy = edited,
  disk,
  cacheId = "edit",
}: {
  source?: DocumentSource;
  kind?: TextDocumentKind;
  copy?: string;
  disk?: string;
  cacheId?: string;
} = {}) {
  const store = workspace();
  const { ports } = fakePorts(store);
  ports.recents.list = getRecent;
  ports.recents.recordText = recordTextRecent;
  const name = kind === "markdown" ? "notes.md" : "notes.html";
  ports.sources.get = async (id) => id === "edit"
    ? { id, kind, name, size: encode(copy).length, bytes: encode(copy) }
    : undefined;
  const bytes = encode(disk ?? copy);
  await openDocument({
    name,
    kind,
    ...documentSourcePayloadFields(source),
    ...(disk === undefined ? { cacheId } : {}),
    size: bytes.length,
    bytes,
  }, {}, ports);
  const [tab] = store.getState().tabs;
  if (!tab) throw new Error("The note did not open");
  return tab;
}

describe("Save after reopening a text document", () => {
  beforeEach(() => {
    localStorage.removeItem(recentKey);
  });
  afterEach(() => {
    localStorage.removeItem(recentKey);
  });

  test("repeated visits keep the edited bytes and the original version for Save", async () => {
    await closeNote();
    for (let i = 0; i < 2; i++) {
      const tab = await openNote();
      expect(tab).toMatchObject({
        text: edited, textDirty: true, source: web, workingCopyCacheId: "edit",
        hash: await digest(edited), sourceHash: await digest(original),
      });
    }
  });

  test("saved edits remain clean after another visit and a session restart", async () => {
    await closeNote({ dirty: false, base: edited });
    const tab = await openNote();
    expect(tab.textDirty).toBe(false);
    const key = "shiori:workspace:v1";
    const previous = localStorage.getItem(key);
    try {
      saveWorkspaceState({ version: 1, activeTabId: tab.id, tabs: [metaFromRuntimeTab(tab)] });
      expect(loadWorkspaceState().tabs[0]).toMatchObject({
        textDirty: false, sourceHash: await digest(edited),
      });
    } finally {
      if (previous === null) localStorage.removeItem(key);
      else localStorage.setItem(key, previous);
    }
  });

  test("an unverified original still requires approval after closing again", async () => {
    await closeNote({ base: null });
    const tab = await openNote();
    expect(tab.textDirty).toBe(true);
    expect(tab.sourceHash).toBeUndefined();
  });

  test("legacy working copies can be saved but cannot vouch for a different original", async () => {
    recordRecent({
      kind: "markdown", name: "notes.md", size: encode(edited).length, pages: 0,
      webFileHandleId: web.id, cacheId: "edit", hash: await digest(edited),
    });
    const tab = await openNote();
    expect(tab.textDirty).toBe(true);
    expect(tab.sourceHash).toBeUndefined();
  });

  test("a damaged record never grants permission to replace different bytes", async () => {
    localStorage.setItem(recentKey, JSON.stringify([{
      kind: "markdown", name: "notes.md", size: 1, pages: 0, savedAt: 1,
      webFileHandleId: web.id, cacheId: "edit", hash: await digest(edited),
      textDirty: "false", sourceHash: await digest(original),
    }]));
    const tab = await openNote();
    expect(tab.textDirty).toBe(true);
    expect(tab.sourceHash).toBeUndefined();
    localStorage.setItem(recentKey, JSON.stringify([{
      kind: "markdown", name: "notes.md", size: 1, pages: 0, savedAt: 1,
      webFileHandleId: web.id, cacheId: "edit", hash: await digest(edited),
      textDirty: true, sourceHash: "fake",
    }]));
    expect((await openNote()).sourceHash).toBeUndefined();
  });

  test("an explicitly selected copy never inherits a different copy's authority", async () => {
    await closeNote();
    const other = await openNote({ cacheId: "other", copy: external });
    expect(other.text).toBe(external);
    expect(other.sourceHash).toBeUndefined();
    await closeNote();
    expect((await openNote({ copy: external })).sourceHash).toBeUndefined();
  });

  test("only the matching original can recover its local changes", async () => {
    await closeNote({ source: path });
    const other = { type: "path", path: "/home/notes.md" } satisfies DocumentSource;
    const separate = await openNote({ source: other, disk: original });
    expect(separate.text).toBe(original);
    const restored = await openNote({ source: path, disk: external });
    expect(restored).toMatchObject({
      text: edited, textDirty: true, sourceHash: await digest(original),
      size: encode(edited).length, workingCopyCacheId: "edit",
    });
  });

  test("a fresh handle read recovers edits without inventing a conflict", async () => {
    await closeNote();
    const restored = await openNote({ disk: original });
    expect(restored).toMatchObject({ text: edited, textDirty: true, sourceHash: await digest(original) });
  });

  test("a local edit is protected even if the file was changed before choosing it again", async () => {
    await closeNote();
    const current = await openNote({ disk: external });
    expect(current.text).toBe(edited);
    expect(current.sourceHash).toBe(await digest(original));
    expect(current.textDirty).toBe(true);
  });

  test("a restored clean Save As does not adopt its edited bytes as the origin", async () => {
    const note = await closeNote({ dirty: false });
    const store = workspace([{ ...note, status: "loading" }], note.id);
    const { ports } = fakePorts(store);
    await openDocument({
      kind: "markdown", name: note.title, size: note.size,
      webFileHandleId: web.id, bytes: encode(edited),
    }, { tabId: note.id, workingCopyCacheId: "edit", skipDuplicateCheck: true }, ports);
    expect(store.getState().tabs[0]).toMatchObject({
      text: edited, textDirty: false, sourceHash: await digest(original),
    });
  });

  test("an identical live file makes a previous local edit clean", async () => {
    await closeNote({ source: path, base: null });
    const restored = await openNote({ source: path, disk: edited });
    expect(restored.text).toBe(edited);
    expect(restored.textDirty).not.toBe(true);
    expect(restored.sourceHash).toBe(await digest(edited));
  });

  test("opening a newer file uses the new bytes when the local copy was synced", async () => {
    await closeNote({ source: path, dirty: false, base: edited });
    const restored = await openNote({ source: path, disk: external });
    expect(restored).toMatchObject({
      text: external, size: encode(external).length, sourceHash: await digest(external),
    });
    expect(restored.textDirty).not.toBe(true);
    expect(restored.workingCopyCacheId).toBeUndefined();
  });

  test("Save As leaves the original's version available for checking later edits", async () => {
    await closeNote({ source: path, dirty: false });
    const recent = await openNote({ source: path });
    expect(recent).toMatchObject({ text: edited, textDirty: false, sourceHash: await digest(original) });
    const manual = await openNote({ source: path, disk: external });
    expect(manual).toMatchObject({ text: edited, textDirty: false, sourceHash: await digest(original) });
  });

  test("HTML keeps its own edits and does not inherit a Markdown file's history", async () => {
    const source = { type: "path", path: "/legal/notes.html" } satisfies DocumentSource;
    await closeNote({ source });
    const html = "<p>Local</p>";
    expect((await openNote({ source, kind: "html", disk: html })).text).toBe(html);
    await closeNote({ source, kind: "html", text: html });
    const reopened = await openNote({ source, kind: "html", copy: html });
    expect(reopened).toMatchObject({
      text: html, textDirty: true, sourceHash: await digest(original),
    });
  });

  test("a cache-only document stays independent of backed files", async () => {
    await closeNote();
    const source = { type: "cache", id: "local" } satisfies DocumentSource;
    const local = await openNote({ source, cacheId: "local", copy: "unrelated" });
    expect(local.source).toEqual(source);
    expect(local.textDirty).not.toBe(true);
    expect(local.text).toBe("unrelated");
  });
});
