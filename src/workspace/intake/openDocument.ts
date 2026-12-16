import { nanoid } from "nanoid";
import {
  sourceForPayload,
  type LoadedDocumentPayload,
} from "../../documents/types";
import {
  assertDocumentWithinFileLimit,
  assertSafeDocxPackage,
} from "../../documents/openPolicy";
import { replaceOrAppendWorkspaceTab } from "../../editor/workspaceTabs";
import { patchWorkspaceTextView } from "../../storage/workspace";
import { publishTextRecent, textReopenCacheId } from "../tabSources";
import { decodeTextDocument } from "../textSources/textEncoding";
import type { WorkspaceRuntimeTab } from "../types";
import { openPdf } from "./openPdf";
import { abandonOpen, findExistingTab, openClaim } from "./shared";
import type {
  DocumentOpenOptions,
  IntakePorts,
  NonPdfPayload,
  TextOpenOptions,
} from "./types";
import { resolveWorkingCopy } from "./workingCopy";

/** Opens any supported document as a tab, or restores it into one. */
export async function openDocument(
  payload: LoadedDocumentPayload,
  options: DocumentOpenOptions,
  ports: IntakePorts,
): Promise<void> {
  if (payload.kind === "pdf") {
    await openPdf(
      {
        name: payload.name,
        size: payload.size,
        bytes: payload.bytes,
        path: payload.path,
        webFileHandleId: payload.webFileHandleId,
        cacheId: payload.cacheId,
        password: options.pdfPassword,
      },
      {
        tabId: options.tabId,
        pdfView: options.pdfView,
        runtimeSnapshot: options.runtimeSnapshot,
        password: options.pdfPassword,
        skipDuplicateCheck: options.skipDuplicateCheck,
        shouldActivate: options.shouldActivate,
        foregroundIntent: options.foregroundIntent,
        claim: options.claim,
        deferPassword: options.deferPassword,
      },
      ports,
    );
    return;
  }
  await openNonPdf({ ...payload, kind: payload.kind }, options, ports);
}

/** Word, Markdown and HTML. They are not queued: they hold no resident slot. */
export async function openNonPdf(
  payload: NonPdfPayload,
  options: TextOpenOptions,
  ports: IntakePorts,
): Promise<void> {
  const { store } = ports;
  try {
    assertDocumentWithinFileLimit(payload.kind, payload.size);
    if (payload.kind === "docx") assertSafeDocxPackage(payload.bytes);
  } catch (err) {
    if (ports.ui.reportDocumentPolicyError(err, payload.name, payload.kind)) {
      if (options.tabId) {
        store.getState().updateTab(options.tabId, (tab) => ({
          ...tab,
          status: "unavailable",
          unavailableDetail: `document-policy:${String(
            (err as { kind?: unknown }).kind ?? "invalid",
          )}`,
          updatedAt: Date.now(),
        }));
      }
      return;
    }
    throw err;
  }
  const { claim, shouldActivate, shouldContinue } = openClaim(ports, options);
  let pendingCacheId = payload.cacheId;
  const abandon = () => abandonOpen(ports, options.tabId, pendingCacheId);
  if (!(await ports.persistActive())) return;
  if (!shouldContinue()) return abandon();
  const supplied = await ports.sources.ensure(payload);
  pendingCacheId = supplied.cacheId;
  const { payload: sourcePayload, hash: contentHash, ...saveState } =
    await resolveWorkingCopy({ payload: supplied, options, ports });
  const tabSource = sourceForPayload(sourcePayload);
  const workingCopyCacheId =
    options.workingCopyCacheId ??
    (tabSource.type !== "cache" ? sourcePayload.cacheId : undefined);
  const existing = options.skipDuplicateCheck
    ? null
    : await findExistingTab({
        ports, kind: payload.kind, candidate: tabSource, hash: contentHash,
        selectedCopyId: payload.cacheId,
      });
  if (existing && existing.id !== options.tabId) {
    if (
      sourcePayload.cacheId &&
      sourcePayload.cacheId !== textReopenCacheId(existing)
    ) {
      ports.sources.removeIfUnreferenced(sourcePayload.cacheId);
    }
    if (!shouldActivate()) {
      if (options.tabId) abandon();
      return;
    }
    await ports.reuseTab({ tabId: existing.id, claim });
    return;
  }
  if (!shouldContinue()) return abandon();

  const tabId = options.tabId ?? nanoid();
  // A .docx is a zip, not text: decoding it would produce mojibake that the
  // Markdown/HTML path would happily render. Binary kinds keep their bytes.
  const isBinary = payload.kind === "docx";
  const decoded = isBinary ? null : decodeTextDocument(sourcePayload.bytes);
  const nextTab: WorkspaceRuntimeTab = {
    id: tabId,
    kind: payload.kind,
    title: payload.name,
    size: sourcePayload.size,
    source: tabSource,
    workingCopyCacheId,
    hash: contentHash,
    text: decoded?.text,
    ...(decoded?.lossy ? { textLossy: true } : {}),
    ...(decoded?.bom ? { textBom: true } : {}),
    ...saveState,
    bytes: isBinary ? sourcePayload.bytes : undefined,
    textView: options.textView ?? patchWorkspaceTextView(undefined, {}),
    status: "loaded",
    updatedAt: Date.now(),
  };
  store.setState({
    tabs: replaceOrAppendWorkspaceTab(store.getState().tabs, nextTab),
  });
  if (shouldActivate()) {
    ports.editors.detach();
    store.getState().setSession({
      activeHash: null,
      exportBaselineSnapshot: null,
      lastExport: null,
      pendingRestore: null,
      deferredDraft: null,
      restoredDraft: null,
    });
    ports.ui.setError(null);
    store.getState().setActiveTab(tabId);
  }
  // Recorded like PDFs, so a closed Markdown/HTML tab is still reachable
  // from the landing.
  publishTextRecent({ store, tab: nextTab, record: ports.recents.recordText });
}
