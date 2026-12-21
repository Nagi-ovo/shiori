import {
  assertDocumentWithinFileLimit,
  DocumentOpenPolicyError,
} from "../../documents/openPolicy";
import {
  detectDocumentKind,
  type DocumentKind,
  type LoadedDocumentPayload,
} from "../../documents/types";
import {
  recentByteSource,
  recentMatchesFile,
  type RecentEntry,
} from "../../editor/recentDocs";
import { isPlatformPdfOpenError } from "../../platform";
import {
  isWebFileHandleOpenError,
  type WebFileHandleDocumentPayload,
  type WebFileHandleOpenErrorCode,
  type WebFileSelection,
} from "../../storage/recentFileHandles";
import type { WorkspaceSourceBlob } from "../../storage/workspace";
import type { TabSourceRead } from "../intake/readTabSource";
import type {
  DocumentOpenOptions,
  PdfOpenInput,
  PdfOpenOptions,
} from "../intake/types";
import type { WorkspaceRuntimeTab } from "../types";
import type { WorkspaceStore } from "../workspaceStore";

/** What the reader is told; App turns these into translated toasts. */
export type AcquireNotice =
  | { kind: "unsupported"; name: string | undefined }
  /** A size or package policy refused a non-PDF document before reading it. */
  | {
      kind: "policyRefused";
      error: DocumentOpenPolicyError;
      name: string;
      documentKind: Exclude<DocumentKind, "pdf">;
    }
  | { kind: "openFailed"; error: unknown; name?: string; detail?: string }
  /** A recent row whose file is gone; the row has been removed. */
  | { kind: "recentMissing"; detail: string }
  /** A recent text document whose working copy is gone; the row is removed. */
  | { kind: "workingCopyMissing"; name: string }
  /** The browser no longer lets us read a recent file; the row stays. */
  | {
      kind: "webAccessLost";
      name: string;
      code?: WebFileHandleOpenErrorCode;
      reauthorize: () => void;
    }
  | { kind: "webAccessGone"; name: string }
  | { kind: "webUnsupported"; name: string }
  /** A restore-failed tab could not reread its file. */
  | { kind: "restoreFailed"; title: string; detail: string; pickAgain: () => void };

type PickedFile = WebFileHandleDocumentPayload;

export type AcquirePorts = {
  store: WorkspaceStore;
  platform: {
    /** Desktop: the native dialog, file paths and file associations. */
    nativePaths: boolean;
    mobileDocumentPicker: boolean;
    isTauri: boolean;
    isMac: boolean;
    kindEnabled: (kind: DocumentKind) => boolean;
    /** The native (desktop or mobile) multi-select document picker. */
    pickDocuments: (
      onFailure: (error: Error, name?: string) => void,
    ) => Promise<LoadedDocumentPayload[]>;
    /** macOS: one panel that returns files and folders. */
    pickPaths: () => Promise<string[]>;
    /** Classifies and opens a path the way drag-drop does. */
    openPath: (path: string) => Promise<void>;
    readPdfAtPath: (
      path: string,
    ) => Promise<{ name: string; size: number; bytes: Uint8Array; path?: string } | null>;
    readDocumentAtPath: (path: string) => Promise<LoadedDocumentPayload | null>;
  };
  webHandles: {
    canUse: () => boolean;
    pick: (request: WebFileSelection) => Promise<void>;
    readDocument: (id: string) => Promise<PickedFile>;
    readPdf: (id: string) => Promise<PickedFile>;
    forget: (id: string | undefined) => void;
  };
  /** The hidden `<input type=file>`, the last-resort picker. */
  clickFileInput: () => void;
  readTabSource: (tab: WorkspaceRuntimeTab) => Promise<TabSourceRead>;
  getCachedSource: (cacheId: string) => Promise<WorkspaceSourceBlob | undefined>;
  hash: (bytes: Uint8Array) => Promise<string>;
  forgetRecent: (entry: RecentEntry) => void;
  open: {
    document: (payload: LoadedDocumentPayload, options?: DocumentOpenOptions) => Promise<unknown>;
    pdf: (input: PdfOpenInput, options?: PdfOpenOptions) => Promise<unknown>;
  };
  coldLoad: (tabId: string) => Promise<void>;
  /** Clears the marker a superseded restore of this tab left behind. */
  settleSupersededLoad: (tabId: string) => void;
  notify: (notice: AcquireNotice) => void;
};

/**
 * Where documents come from before intake opens them: the file picker on
 * each platform, dropped files, recents, and a restore-failed tab picking
 * its file again. Every route ends in `open.document` or `open.pdf`.
 *
 * Several files are opened one after another, in the order they were
 * picked: in parallel every open would race, and the open generation keeps
 * only the last.
 */
export function createDocumentAcquisition(ports: AcquirePorts) {
  const { platform, webHandles } = ports;
  const webHandlesUsable = () => !platform.isTauri && webHandles.canUse();
  const nativePicker = () => platform.nativePaths || platform.mobileDocumentPicker;

  const acceptedKind = (name: string): DocumentKind | null => {
    const kind = detectDocumentKind(name);
    if (kind && platform.kindEnabled(kind)) return kind;
    ports.notify({ kind: "unsupported", name });
    return null;
  };

  const forgetMissing = (entry: RecentEntry, detail: string) => {
    ports.forgetRecent(entry);
    webHandles.forget(entry.webFileHandleId);
    ports.notify({ kind: "recentMissing", detail });
  };

  /** Browser drops and the fallback picker are both one selection. */
  async function openFiles(files: File[]): Promise<void> {
    let foregroundIntent: number | undefined;
    for (const file of files) {
      const { name, size } = file;
      const kind = acceptedKind(name);
      if (!kind) continue;
      try {
        if (kind !== "pdf") assertDocumentWithinFileLimit(kind, size);
        // Claim before reading, so a later choice can win during I/O. Read
        // only this file until its tab or password request is ready.
        foregroundIntent ??= ports.store.getState().claimForegroundIntent();
        const bytes = new Uint8Array(await file.arrayBuffer());
        await ports.open.document({ kind, name, size, bytes }, { foregroundIntent });
      } catch (error) {
        if (kind !== "pdf" && error instanceof DocumentOpenPolicyError) {
          ports.notify({ kind: "policyRefused", error, name, documentKind: kind });
        } else {
          ports.notify({ kind: "openFailed", error, name, detail: name });
        }
      }
    }
  }

  async function openBatch(files: LoadedDocumentPayload[]): Promise<void> {
    // Claiming foreground backgrounds slower opens. A cancel or a selection
    // with no supported documents must leave the current intent in place.
    if (!files.length) return;
    const foregroundIntent = ports.store.getState().claimForegroundIntent();
    for (const file of files) {
      await ports.open.document(file, { foregroundIntent });
    }
  }

  /**
   * Opens the platform's picker: the native dialog on desktop (absolute
   * paths) and mobile, the File System Access picker on Chromium (a handle
   * that survives reload), the plain file input elsewhere.
   */
  async function pick(files?: File[]): Promise<void> {
    if (files) return openFiles(files);
    const onError = (error: unknown, name?: string) =>
      ports.notify({ kind: "openFailed", error, name });
    try {
      if (nativePicker()) {
        await openBatch(await platform.pickDocuments(onError));
      } else if (webHandlesUsable()) {
        await webHandles.pick({
          kind: "documents",
          onError,
          open: (files) => openBatch(files.flatMap((file) => {
            const kind = acceptedKind(file.name);
            return kind ? [{ ...file, kind }] : [];
          })),
        });
      } else {
        ports.clickFileInput();
      }
    } catch (error) {
      onError(error);
    }
  }

  /**
   * The navigator's Add control. macOS returns files and folders from one
   * panel, each classified like a drop; Windows and Linux dialogs cannot mix
   * the two, so there it is the document picker.
   */
  async function pickWorkspaceTarget(): Promise<void> {
    if (!platform.isMac || !platform.nativePaths) {
      await pick();
      return;
    }
    try {
      for (const path of await platform.pickPaths()) {
        await platform.openPath(path);
      }
    } catch (error) {
      ports.notify({ kind: "openFailed", error });
    }
  }

  /** A restore-failed tab reads its file again, into the same tab. */
  async function reselectTab(tabId: string): Promise<void> {
    const tab = ports.store.getState().tabs.find((candidate) => candidate.id === tabId);
    if (!tab) return;
    if (tab.unavailableDetail === "pdf-password-required") {
      ports.store.getState().updateTab(tabId, (current) => ({
        ...current,
        status: "unloaded",
        unavailableDetail: undefined,
      }));
      await ports.coldLoad(tabId);
      return;
    }
    const intoTab = {
      tabId,
      pdfView: tab.pdfView,
      textView: tab.textView,
      skipDuplicateCheck: true,
    };
    if (tab.source.type === "webFileHandle" && !platform.isTauri) {
      try {
        const loaded = await ports.readTabSource(tab);
        await ports.open.document(loaded.payload, {
          ...intoTab,
          workingCopyCacheId: loaded.workingCopyCacheId,
        });
        ports.settleSupersededLoad(tabId);
      } catch (error) {
        ports.notify({
          kind: "restoreFailed",
          title: tab.title,
          detail: error instanceof Error ? error.message : String(error),
          pickAgain: () => {
            void pick();
          },
        });
      }
      return;
    }
    if (webHandlesUsable()) {
      try {
        await webHandles.pick({
          kind: "document",
          open: async (picked) => {
            const kind = acceptedKind(picked.name);
            if (!kind) return;
            await ports.open.document({ ...picked, kind }, intoTab);
            ports.settleSupersededLoad(tabId);
          },
        });
      } catch (error) {
        ports.notify({ kind: "openFailed", error, name: tab.title });
      }
      return;
    }
    // Desktop and mobile once had no tab-targeted reselect: the generic
    // picker's result matched this very tab as a duplicate, so choosing the
    // same file again did nothing and the restore-failed screen stayed up.
    if (nativePicker()) {
      try {
        const [first, ...rest] = await platform.pickDocuments((error, name) =>
          ports.notify({ kind: "openFailed", error, name: name ?? tab.title }),
        );
        if (!first) return;
        const foregroundIntent = ports.store.getState().claimForegroundIntent();
        await ports.open.document(first, {
          ...intoTab,
          foregroundIntent,
          shouldActivate: () =>
            ports.store.getState().activeTabId === tabId &&
            ports.store.getState().tabs.some((candidate) => candidate.id === tabId),
        });
        ports.settleSupersededLoad(tabId);
        // Multi-select still honours the extra picks, as new tabs.
        for (const payload of rest) {
          await ports.open.document(payload, { foregroundIntent });
        }
      } catch (error) {
        ports.notify({ kind: "openFailed", error, name: tab.title });
      }
      return;
    }
    await pick();
  }

  /** Picks a recent PDF again after the browser dropped its handle. */
  async function reauthorizeRecent(entry: RecentEntry): Promise<void> {
    if (!webHandles.canUse()) {
      ports.notify({ kind: "webAccessGone", name: entry.name });
      return;
    }
    try {
      await webHandles.pick({
        kind: "pdf",
        open: async (picked) => {
          const hash = await ports.hash(picked.bytes);
          const file = { ...picked, hash };
          await ports.open.pdf({
            ...file,
            replaceRecentEntry: recentMatchesFile(entry, file) ? entry : undefined,
          });
        },
      });
    } catch (error) {
      ports.notify({ kind: "openFailed", error, name: entry.name });
    }
  }

  /**
   * A web handle the browser revoked or forgot. Unlike a missing desktop
   * path the row stays: the reader can grant access again or forget it.
   */
  const webAccessLost = (entry: RecentEntry, error?: unknown) => {
    if (!webHandles.canUse()) {
      ports.notify({ kind: "webUnsupported", name: entry.name });
      return;
    }
    ports.notify({
      kind: "webAccessLost",
      name: entry.name,
      code: isWebFileHandleOpenError(error) ? error.code : undefined,
      reauthorize: () => {
        void reauthorizeRecent(entry);
      },
    });
  };

  async function reopenTextRecent(entry: RecentEntry): Promise<boolean> {
    const originPath = entry.path && platform.nativePaths ? entry.path : undefined;
    const originHandle =
      entry.webFileHandleId && !platform.isTauri ? entry.webFileHandleId : undefined;
    try {
      // A text working copy is newer than its origin. Open it, carrying the
      // origin forward so relative images and document identity still work.
      const location = recentByteSource(entry);
      if (location.type === "cache") {
        const source = await ports.getCachedSource(location.id);
        if (source && source.kind === entry.kind && source.kind !== "pdf") {
          await ports.open.document({
            kind: source.kind,
            name: source.name,
            size: source.size,
            bytes: source.bytes,
            path: originPath,
            webFileHandleId: originHandle,
            cacheId: source.id,
          });
          return true;
        }
        ports.forgetRecent(entry);
        ports.notify(
          originPath || originHandle
            ? { kind: "workingCopyMissing", name: entry.name }
            : { kind: "recentMissing", detail: entry.name },
        );
        return false;
      }
      if (originPath) {
        const payload = await platform.readDocumentAtPath(originPath);
        if (!payload) throw new Error("recent-missing");
        await ports.open.document(payload);
        return true;
      }
      if (originHandle) {
        const picked = await webHandles.readDocument(originHandle);
        const kind = detectDocumentKind(picked.name);
        if (!kind) throw new Error("unsupported-document");
        await ports.open.document({ ...picked, kind, webFileHandleId: originHandle });
        return true;
      }
    } catch (error) {
      if (isPlatformPdfOpenError(error) && error.code === "unavailable") {
        forgetMissing(entry, entry.path ?? entry.name);
        return false;
      }
      if (isWebFileHandleOpenError(error)) {
        webAccessLost(entry, error);
        return false;
      }
      ports.notify({
        kind: "openFailed",
        error,
        name: entry.name,
        detail: entry.path ?? entry.name,
      });
      return false;
    }
    forgetMissing(entry, entry.path ?? entry.name);
    return false;
  }

  /**
   * Opens a recent document. Desktop paths are hard pointers, so a missing
   * file drops its row; web handles are softer and keep theirs for a retry.
   * True when the document opened.
   */
  async function reopenRecent(entry: RecentEntry): Promise<boolean> {
    if (entry.kind && entry.kind !== "pdf") return reopenTextRecent(entry);
    const location = recentByteSource(entry);
    if (location.type === "path" && platform.nativePaths) {
      try {
        const payload = await platform.readPdfAtPath(location.path);
        if (payload) {
          await ports.open.pdf({
            name: payload.name,
            size: payload.size,
            bytes: payload.bytes,
            path: payload.path,
          });
          return true;
        }
      } catch (error) {
        ports.forgetRecent(entry);
        webHandles.forget(entry.webFileHandleId);
        if (isPlatformPdfOpenError(error) && error.code === "unavailable") {
          ports.notify({ kind: "recentMissing", detail: location.path });
        } else {
          ports.notify({ kind: "openFailed", error, name: entry.name, detail: location.path });
        }
        return false;
      }
      forgetMissing(entry, location.path);
      return false;
    }
    if (location.type === "webFileHandle" && !platform.isTauri) {
      try {
        const payload = await webHandles.readPdf(location.id);
        await ports.open.pdf({
          name: payload.name,
          size: payload.size,
          bytes: payload.bytes,
          webFileHandleId: location.id,
        });
        return true;
      } catch (error) {
        webAccessLost(entry, error);
        return false;
      }
    }
    if (location.type === "cache") {
      try {
        const source = await ports.getCachedSource(location.id);
        if (!source || source.kind !== "pdf") throw new Error("recent-cache-missing");
        await ports.open.pdf({
          name: source.name,
          size: source.size,
          bytes: source.bytes,
          cacheId: source.id,
          replaceRecentEntry: entry,
        });
        return true;
      } catch {
        forgetMissing(entry, entry.name);
        return false;
      }
    }
    forgetMissing(entry, entry.path ?? entry.name);
    return false;
  }

  return { openFiles, pick, pickWorkspaceTarget, reselectTab, reopenRecent };
}

export type DocumentAcquisition = ReturnType<typeof createDocumentAcquisition>;
