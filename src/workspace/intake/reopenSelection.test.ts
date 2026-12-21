import "../../test/buildGlobals";
import { describe, expect, test } from "bun:test";
import { createSerialQueue } from "../../shared/serialQueue";
import { sha256Hex } from "../../storage/hash";
import { captureSuspendedPdfSnapshot } from "../../storage/runtimeSessions";
import type { WorkspaceRuntimeTab } from "../types";
import { coldLoadTab, markSupersededLoad, type ColdLoadPorts } from "./coldLoad";
import { openPdf } from "./openPdf";
import { retryPassword } from "./retryPassword";
import { bytes, fakeEngine, fakePorts, pdf, workspace } from "./testing";

const selected = pdf("report.pdf");
const saved: WorkspaceRuntimeTab = {
  id: "first",
  kind: "pdf",
  title: selected.name,
  source: { type: "path", path: selected.path },
  size: selected.size,
  updatedAt: 0,
  status: "unloaded",
};

function selection() {
  const store = workspace([saved]);
  const { ports: base, editors, log } = fakePorts(store);
  const ports: ColdLoadPorts = {
    ...base,
    enqueuePdfOpen: createSerialQueue(),
    markSuperseded: markSupersededLoad,
    readTabSource: async () => ({ payload: { kind: "pdf", ...selected } }),
    readRuntimeSession: async () => null,
    storageRepaired: async () => {},
    credential: () => undefined,
    reportRestoreFailed: (_tab, detail) => { throw new Error(detail); },
    reuseTab: async ({ tabId, claim }) => {
      store.getState().setActiveTab(tabId);
      await coldLoadTab(tabId, ports, { kind: "reuse", claim });
    },
  };
  const foregroundIntent = store.getState().claimForegroundIntent();
  return { ports, store, editors, log, foregroundIntent };
}

async function askForSavedTab(route: "selection" | "external" = "selection") {
  const batch = selection();
  const { store, ports, foregroundIntent, log } = batch;
  const { engine } = fakeEngine();
  ports.engine.load = async (data, options) => {
    if (data[0] === 1 && options.password !== "answer") {
      throw Object.assign(new Error("Locked"), { name: "PasswordException" });
    }
    return engine.load(data, options);
  };
  const claim = store.getState().claimOpen(route === "selection" ? foregroundIntent : undefined);
  store.getState().setActiveTab(saved.id);
  await coldLoadTab(saved.id, ports, { kind: "reuse", claim });
  const pending = log.passwords.shift();
  if (!pending) throw new Error("The selected report did not prompt");
  return { ...batch, pending };
}

describe("opening a selection containing a saved PDF tab", () => {
  test("an independent path can still be unlocked after another file arrives", async () => {
    const { ports, pending, store } = await askForSavedTab("external");
    await openPdf(pdf("other.pdf", 2), {}, ports);
    expect(store.getState().activeTabId).not.toBe(saved.id);
    await retryPassword({ ports, pending, password: "answer" });
    expect(store.getState().tabs[0]?.status).toBe("loaded");
    expect(store.getState().activeTabId).toBe(saved.id);
  });

  test("resumes its session through the PDF queue and continues to the next file", async () => {
    const { ports, store, editors, foregroundIntent } = selection();
    const original = pdf("original.pdf", 8);
    await openPdf(original, { foregroundIntent }, ports);
    const editor = editors.get(store.getState().activeTabId ?? "");
    if (!editor) throw new Error("Original did not open");
    editor.getState().insertBlankPage(null);
    const snapshot = captureSuspendedPdfSnapshot(editor);
    const sessionBytes = bytes(7, 7, 7, 7);
    const hash = await sha256Hex(sessionBytes);
    ports.readRuntimeSession = async (tabId) => ({
      tabId, bytes: sessionBytes, blobHash: hash, snapshot, lastTouched: 0,
    });

    await openPdf(selected, { foregroundIntent }, ports);
    expect(store.getState().activeTabId).toBe(saved.id);
    expect(store.getState().tabs[0]).toMatchObject({ id: saved.id, hash, status: "loaded" });
    expect(editors.get(saved.id)?.getState().model.pages).toHaveLength(3);

    await openPdf(pdf("paper.pdf", 4), { foregroundIntent }, ports);
    const { tabs, activeTabId } = store.getState();
    expect(tabs).toHaveLength(3);
    expect(tabs.find((tab) => tab.id === activeTabId)?.title).toBe("paper.pdf");
  });

  test("a password answer still reaches the saved tab after a sibling opens", async () => {
    const { ports, pending, store, foregroundIntent } = await askForSavedTab();
    await openPdf(pdf("sibling.pdf", 2), { foregroundIntent }, ports);
    expect(store.getState().activeTabId).not.toBe(saved.id);
    const again = await retryPassword({ ports, pending, password: "wrong" });
    if (!again) throw new Error("Lost the prompt after a wrong answer");
    await retryPassword({ ports, pending: again, password: "answer" });

    expect(store.getState().tabs).toHaveLength(2);
    expect(store.getState().tabs[0]).toMatchObject({ id: saved.id, status: "loaded" });
    expect(store.getState().activeTabId).toBe(saved.id);
    expect(store.getState().claimOpen(foregroundIntent).ownsForeground()).toBe(true);
  });

  test("an answer from an earlier selection cannot replace the new tab", async () => {
    const { ports, store, pending, editors } = await askForSavedTab();
    await openPdf(pdf("new.pdf", 3), {}, ports);
    const active = store.getState().activeTabId;
    expect(active).not.toBe(saved.id);
    await retryPassword({ ports, pending, password: "answer" });
    expect(store.getState().activeTabId).toBe(active);
    expect(editors.has(saved.id)).toBe(false);
  });

  test("a stale answer cannot overwrite a replacement in the same tab", async () => {
    const { ports, store, pending, editors } = await askForSavedTab();
    const source = { type: "path", path: "/different.pdf" } satisfies WorkspaceRuntimeTab["source"];
    store.getState().updateTab(saved.id, (tab) => ({ ...tab, source, status: "loaded" }));
    await retryPassword({ ports, pending, password: "answer" });
    expect(store.getState().tabs[0]?.source).toEqual(source);
    expect(editors.has(saved.id)).toBe(false);
  });

  test("a stale answer cannot bring back a closed report", async () => {
    const { ports, store, pending, editors } = await askForSavedTab();
    store.setState({ tabs: [], activeTabId: null });
    await retryPassword({ ports, pending, password: "answer" });
    expect(store.getState().tabs).toEqual([]);
    expect(editors.has(saved.id)).toBe(false);
  });

  test("a stale answer cannot reset a report now being edited", async () => {
    const { ports, store, pending, editors } = await askForSavedTab();
    store.getState().updateTab(saved.id, (tab) => ({ ...tab, status: "loaded" }));
    await retryPassword({ ports, pending, password: "answer" });
    expect(editors.has(saved.id)).toBe(false);
  });

  test("a newer navigation wins between duplicate detection and activation", async () => {
    const { ports, store, foregroundIntent } = selection();
    const queue = ports.enqueuePdfOpen;
    ports.enqueuePdfOpen = (task) => queue(async () => {
      const result = await task();
      store.getState().claimNavigation();
      return result;
    });
    await openPdf(selected, { foregroundIntent }, ports);
    expect(store.getState().activeTabId).toBeNull();
    expect(store.getState().tabs[0]?.status).toBe("unloaded");
  });
});
