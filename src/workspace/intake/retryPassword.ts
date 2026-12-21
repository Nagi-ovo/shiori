import { sha256Hex } from "../../storage/hash";
import { openPdf } from "./openPdf";
import type { IntakePorts, PendingPassword } from "./types";

async function selectedBytes({
  input,
  sources,
}: {
  input: PendingPassword["input"];
  sources: IntakePorts["sources"];
}): Promise<Uint8Array | undefined> {
  if (input.kind === "snapshot") return input.bytes;
  const source = await sources.get(input.cacheId).catch(() => undefined);
  if (source?.kind !== "pdf" || source.size !== input.size) return;
  if ((await sha256Hex(source.bytes)) === input.hash) return source.bytes;
}

/**
 * A wrong password is an answer to this request. Capture it here instead
 * of sending a new document to the back of the reader's selection.
 */
export async function retryPassword({
  pending,
  password,
  ports,
}: {
  pending: PendingPassword;
  password: string;
  ports: IntakePorts;
}): Promise<PendingPassword | undefined> {
  const { input, options } = pending;
  if (options.tabId) {
    // A restore may have been closed or replaced while its prompt waited
    // behind another PDF. Never replace an editor that is already live.
    const tab = ports.store.getState().tabs.find((item) => item.id === options.tabId);
    if (tab?.status !== "loading" && tab?.status !== "unavailable") return;
  }
  // A new navigation during the cache read must win the screen.
  const claim = ports.store.getState().claimOpen(options.foregroundIntent);
  const bytes = await selectedBytes({ input, sources: ports.sources });
  if (!bytes) {
    if (input.cacheId) ports.sources.removeIfUnreferenced(input.cacheId);
    ports.ui.reportWorkingCopyMissing(input.name);
    return;
  }
  let next: PendingPassword | undefined;
  await openPdf({ ...input, bytes, password }, { ...options, claim }, {
    ...ports,
    ui: {
      ...ports.ui,
      requestPassword: (request) => { next = { ...request, input }; },
    },
  });
  return next;
}
