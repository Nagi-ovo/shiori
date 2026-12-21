import "../../test/buildGlobals";
import { describe, expect, test } from "bun:test";
import { openPdf } from "./openPdf";
import { retryPassword } from "./retryPassword";
import { bytes, deferred, fakeEngine, fakePorts, pdf, workspace } from "./testing";

// Stand in for the encrypted engine only. Opening, tab selection, hashing,
// the decision to prompt and the entire retry all run through intake.
async function challenge(route: "upload" | "file") {
  const store = workspace();
  const { engine } = fakeEngine();
  const { ports, log } = fakePorts(store);
  const delivered: string[] = [];
  const missing: string[] = [];
  ports.engine.load = async (input, options) => {
    if (options.password) delivered.push(options.password);
    if (options.password !== "correct") {
      throw Object.assign(new Error("Locked"), { name: "PasswordException" });
    }
    return engine.load(input, options);
  };
  ports.ui.reportWorkingCopyMissing = (name) => missing.push(name);
  const original = pdf("Finance.pdf");
  const stored = {
    id: "cache-Finance.pdf",
    kind: "pdf",
    name: original.name,
    size: original.size,
    bytes: original.bytes.slice(),
  } satisfies NonNullable<Awaited<ReturnType<typeof ports.sources.get>>>;
  ports.sources.get = async (id) => id === stored.id ? stored : undefined;
  await openPdf({ ...original, path: route === "file" ? original.path : undefined }, {}, ports);
  const pending = log.passwords.shift();
  if (!pending) throw new Error("Expected a password challenge");
  return { store, ports, pending, delivered, log, stored, missing };
}

describe("retrying a protected PDF", () => {
  const routes: Parameters<typeof challenge>[0][] = ["upload", "file"];
  test.each(routes)("the next attempt belongs to this %s", async (route) => {
    const { store, ports, pending, delivered, log } = await challenge(route);
    const next = await retryPassword({ pending, password: "wrong", ports });
    if (!next) throw new Error("Expected another attempt");
    expect(next.input.name).toBe("Finance.pdf");
    expect(next.wrongPassword).toBe(true);
    expect(log.passwords).toEqual([]);
    expect(store.getState().tabs).toHaveLength(0);
    await retryPassword({ pending: next, password: "correct", ports });
    expect(delivered).toEqual(["wrong", "correct"]);
    expect(store.getState().tabs.map((tab) => tab.title)).toEqual(["Finance.pdf"]);
    expect(store.getState().tabs[0]?.source.type).toBe(route === "file" ? "path" : "cache");
  });

  test.each(["gone", "changed", "unreadable"])("the local copy is %s, so the password stays private", async (state) => {
    const { store, pending, ports, delivered, log, stored, missing } = await challenge("upload");
    ports.sources.get = async () => {
      if (state === "unreadable") throw new Error("Storage unavailable");
      if (state === "changed") return { ...stored, bytes: bytes(4, 3, 2, 1) };
      return undefined;
    };
    await retryPassword({ pending, password: "correct", ports });
    expect(delivered).toEqual([]);
    expect(missing).toEqual(["Finance.pdf"]);
    expect(log.removedCaches).toContain(stored.id);
    expect(store.getState().tabs).toHaveLength(0);
  });

  test("a slow cached read cannot change the user's new selection", async () => {
    const { ports, pending, store, stored } = await challenge("upload");
    const read = deferred<typeof stored>();
    ports.sources.get = () => read.promise;
    const task = retryPassword({ pending, password: "correct", ports });
    store.getState().claimNavigation();
    read.resolve(stored);
    await task;
    expect(store.getState().tabs.map((tab) => tab.title)).toEqual(["Finance.pdf"]);
    expect(store.getState().activeTabId).toBeNull();
  });
});
