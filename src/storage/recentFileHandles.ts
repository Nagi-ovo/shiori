import Dexie, { type Table } from "dexie";
import {
  detectDocumentKind,
  DOCUMENT_PICKER_ACCEPT,
} from "../documents/types";
import {
  assertDocumentWithinFileLimit,
  assertSafeDocxPackage,
  DocumentOpenPolicyError,
} from "../documents/openPolicy";
import { recentSourceIds } from "../editor/recentDocs";
import { reserveWebFileHandles, workspaceWebFileHandleIds } from "./workspaceSourceReservations";
import { assertPdfWithinFileLimit, MAX_PDF_BYTES } from "../pdf/openPolicy";

const DB_NAME = "shiori-recent-file-handles";
const MAX_HANDLES = 24;

type WebFilePermissionState = "granted" | "denied" | "prompt";
type WebFilePermissionMode = "read" | "readwrite";
type WebFilePermissionDescriptor = { mode: WebFilePermissionMode };
type WebWritableFileStream = {
  write: (data: string | BufferSource | Blob) => Promise<void>;
  close: () => Promise<void>;
  abort?: (reason?: unknown) => Promise<void>;
};
export type WebFileHandle = {
  name: string;
  getFile: () => Promise<File>;
  // Present only in browsers with the writable half of the File System Access
  // API (Chromium today; Safari and Firefox ship the read half only).
  createWritable?: (options?: {
    keepExistingData?: boolean;
  }) => Promise<WebWritableFileStream>;
  isSameEntry?: (other: WebFileHandle) => Promise<boolean>;
  queryPermission?: (
    descriptor: WebFilePermissionDescriptor,
  ) => Promise<WebFilePermissionState>;
  requestPermission?: (
    descriptor: WebFilePermissionDescriptor,
  ) => Promise<WebFilePermissionState>;
};

type WindowWithFileSystemPicker = Window & {
  showOpenFilePicker?: WebFilePicker;
};

type WebFilePicker = (options?: {
  multiple?: boolean;
  excludeAcceptAllOption?: boolean;
  types?: WebFilePickerType[];
}) => Promise<WebFileHandle[]>;

type WebFilePickerType = {
  description?: string;
  accept: typeof DOCUMENT_PICKER_ACCEPT;
};

type RecentFileHandleRecord = {
  id: string;
  name: string;
  handle: WebFileHandle;
  savedAt: number;
};

export type WebFileHandlePdfPayload = {
  name: string;
  size: number;
  bytes: Uint8Array;
  webFileHandleId?: string;
};

export type WebFileHandleDocumentPayload = WebFileHandlePdfPayload;

export type WebFileHandleOpenErrorCode =
  | "handleMissing"
  | "permissionDenied"
  | "fileUnavailable"
  | "notPdf";

export class WebFileHandleOpenError extends Error {
  readonly code: WebFileHandleOpenErrorCode;

  constructor(
    code: WebFileHandleOpenErrorCode,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "WebFileHandleOpenError";
    this.code = code;
  }
}

export function isWebFileHandleOpenError(
  err: unknown,
): err is WebFileHandleOpenError {
  return err instanceof WebFileHandleOpenError;
}

class RecentFileHandlesDb extends Dexie {
  handles!: Table<RecentFileHandleRecord, string>;

  constructor() {
    super(DB_NAME);
    this.version(1).stores({
      handles: "id, savedAt",
    });
  }
}

const db = new RecentFileHandlesDb();

function browserPicker(): WebFilePicker | undefined {
  if (typeof window === "undefined") return undefined;
  const host: WindowWithFileSystemPicker = window;
  return host.showOpenFilePicker;
}

export function canUseWebFileHandles(): boolean {
  return typeof browserPicker() === "function" && typeof indexedDB !== "undefined";
}

export type WebFileSelection =
  | {
      kind: "documents";
      open: (files: WebFileHandleDocumentPayload[]) => Promise<void>;
      onError: (error: unknown, name?: string) => void;
    }
  | {
      kind: "document" | "pdf";
      open: (file: WebFileHandleDocumentPayload) => Promise<void>;
    };

async function selectHandles({
  picker,
  kind,
}: {
  picker: WebFilePicker;
  kind: WebFileSelection["kind"];
}): Promise<WebFileHandle[]> {
  try {
    return await picker({
      multiple: kind === "documents",
      // A PDF command must not offer an "All files" override.
      excludeAcceptAllOption: kind === "pdf",
      types: kind === "pdf"
        ? [{ description: "PDF", accept: { "application/pdf": [".pdf"] } }]
        : [{ description: "Documents", accept: DOCUMENT_PICKER_ACCEPT }],
    });
  } catch (err) {
    if (isPickerAbort(err)) return [];
    throw err;
  }
}

/** An insertion needs only the bytes. Never save or refresh its grant. */
export async function pickPdfForInsertion(): Promise<WebFileHandlePdfPayload | null> {
  const picker = browserPicker();
  return picker ? pickPdfForInsertionUsing(picker) : null;
}

async function pickPdfForInsertionUsing(picker: WebFilePicker) {
  const [handle] = await selectHandles({ picker, kind: "pdf" });
  return handle ? readPickedWebFileHandle({ handle, requiredKind: "pdf" }) : null;
}

/**
 * The picker owns the entire handoff. A tab may be waiting on a password
 * while another window makes room in the very same handle store.
 */
export async function pickWebFiles(request: WebFileSelection): Promise<void> {
  const picker = browserPicker();
  if (picker) await pickWebFilesUsing({ request, picker });
}

async function pickWebFilesUsing({
  request,
  picker,
}: {
  request: WebFileSelection;
  picker: WebFilePicker;
}): Promise<void> {
  const handles = await selectHandles({ picker, kind: request.kind });
  const first = handles[0];
  if (!first) return;

  const selection = reserveWebFileHandles();
  const read = async (handle: WebFileHandle) => {
    const payload = await readPickedWebFileHandle({
      handle,
      requiredKind: request.kind === "pdf" ? "pdf" : undefined,
    });
    // Acquisition reports unsupported files by name. They need no grant.
    if (!detectDocumentKind(payload.name)) return payload;
    const webFileHandleId = await rememberWebFileHandle({ handle, hold: selection.hold })
      .catch((error) => {
        console.warn("web file handle persistence failed", error);
        return undefined;
      });
    return { ...payload, webFileHandleId };
  };
  try {
    if (request.kind !== "documents") {
      await request.open(await read(first));
      return;
    }
    const files: WebFileHandleDocumentPayload[] = [];
    for (const handle of handles) {
      try {
        files.push(await read(handle));
      } catch (error) {
        request.onError(error, handle.name);
      }
    }
    if (files.length) await request.open(files);
  } finally {
    selection.release();
    await pruneWebFileHandles();
  }
}

export async function readPdfFromWebFileHandle(
  webFileHandleId: string,
): Promise<WebFileHandlePdfPayload> {
  return readDocumentFromWebFileHandle(webFileHandleId);
}

export async function readDocumentFromWebFileHandle(
  webFileHandleId: string,
): Promise<WebFileHandleDocumentPayload> {
  const record = await db.handles.get(webFileHandleId);
  if (!record) {
    throw new WebFileHandleOpenError(
      "handleMissing",
      "Saved browser file handle is missing",
    );
  }
  const payload = await readWebFileHandle(record.handle, webFileHandleId);
  await touchWebFileHandle(webFileHandleId);
  return payload;
}

/**
 * Writes edited text back through the handle the document was opened from.
 *
 * Only Chromium-family browsers implement the writable half of the File System
 * Access API, so `createWritable` being absent is an ordinary outcome, not a
 * failure — it reports `"unsupported"` and the caller falls back to a download.
 * Write permission is a *separate* grant from the read permission taken at
 * open, and requesting it needs a user gesture: call this straight out of the
 * click / keydown handler, never after an await that yields to a timer.
 */
export type WebFileHandleWriteResult =
  | "written"
  | "unsupported"
  | "permissionDenied"
  | "handleMissing"
  | "changed"
  // `unchanged` could not read the file, so nothing was written.
  | "unverified";

export async function writeTextToWebFileHandle(
  webFileHandleId: string,
  text: string,
  unchanged?: (current: Uint8Array) => Promise<boolean>,
): Promise<WebFileHandleWriteResult> {
  const record = await db.handles.get(webFileHandleId);
  if (!record) return "handleMissing";
  const result = await writeTextToHandle(record.handle, text, unchanged);
  // Saving counts as use. Eviction is LRU over savedAt, and only the READ
  // path refreshed it — so a tab left open for a long editing session, saved
  // repeatedly but never re-read, aged out and had its handle deleted from
  // under it. The next ⌘S then failed with "the browser forgot the saved
  // file permission" on a document the reader had been working in all along.
  if (result === "written") await touchWebFileHandle(webFileHandleId);
  return result;
}

async function writeTextToHandle(
  handle: WebFileHandle,
  text: string,
  unchanged?: (current: Uint8Array) => Promise<boolean>,
): Promise<WebFileHandleWriteResult> {
  if (typeof handle.createWritable !== "function") return "unsupported";
  if (!(await ensurePermission(handle, "readwrite"))) return "permissionDenied";
  // Checked after the grant: the request needs the click's activation, which
  // reading the file first could outlive. A check that cannot read the file
  // vouches for nothing; only a deleted file is left to the write to report.
  if (unchanged) {
    let current: Uint8Array | null = null;
    try {
      current = new Uint8Array(await (await handle.getFile()).arrayBuffer());
    } catch (err) {
      if ((err as { name?: unknown } | null)?.name !== "NotFoundError") return "unverified";
    }
    if (current && !(await unchanged(current))) return "changed";
  }
  // Not keepExistingData: the tab holds the whole document, so the write is a
  // full replace. Keeping the old bytes would leave a tail behind whenever the
  // edited text is shorter than what was on disk.
  const writable = await handle.createWritable({ keepExistingData: false });
  try {
    await writable.write(text);
  } catch (err) {
    // Abort discards the staged file so a half-written document never lands
    // on top of the user's original.
    await writable.abort?.(err).catch(() => {});
    throw err;
  }
  await writable.close();
  return "written";
}

/** Whether this handle id is still remembered; true when that is unknown. */
export async function webFileHandleExists(id: string): Promise<boolean> {
  try {
    return Boolean(await db.handles.get(id));
  } catch {
    return true;
  }
}

export async function forgetWebFileHandle(
  webFileHandleId: string | undefined,
): Promise<void> {
  if (!webFileHandleId) return;
  try {
    await db.handles.delete(webFileHandleId);
  } catch {
    // Best-effort cleanup only; the localStorage recent entry is already gone.
  }
}

async function rememberWebFileHandle({
  handle,
  hold,
}: {
  handle: WebFileHandle;
  hold: (id: string) => void;
}): Promise<string> {
  const existing = await findExistingHandle(handle);
  const id = existing?.id ?? makeHandleId();
  hold(id);
  // Another window may have reclaimed an unused row during isSameEntry.
  // A put restores that exact identity in either case.
  await db.handles.put({ id, name: handle.name, handle, savedAt: Date.now() });
  return id;
}

async function findExistingHandle(
  handle: WebFileHandle,
): Promise<RecentFileHandleRecord | null> {
  if (!handle.isSameEntry) return null;
  try {
    const records = await db.handles.toArray();
    for (const record of records) {
      if (await record.handle.isSameEntry?.(handle)) return record;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Keep at most 24 grants whenever there are enough unused ones to retire.
 * Tabs, selections and recent documents still need their original files.
 * Serialize the age check and deletion with writes from every window.
 */
export async function pruneWebFileHandles(): Promise<void> {
  try {
    await db.transaction("rw", db.handles, async () => {
      const oldestFirst = await db.handles.orderBy("savedAt").primaryKeys();
      const excess = oldestFirst.length - MAX_HANDLES;
      if (excess <= 0) return;
      const recent = recentSourceIds("webFileHandleId");
      if (!recent) return;
      const live = workspaceWebFileHandleIds();
      const unused = oldestFirst.filter((id) => !live.has(id) && !recent.has(id));
      if (unused.length) await db.handles.bulkDelete(unused.slice(0, excess));
    });
  } catch (error) {
    // The selection already opened. Retry on the next workspace change.
    console.warn("web file handle cleanup failed", error);
  }
}

async function touchWebFileHandle(id: string): Promise<void> {
  try {
    await db.handles.update(id, { savedAt: Date.now() });
  } catch (error) {
    // A successful file read remains successful if recency bookkeeping fails.
    console.warn("web file handle recency update failed", error);
  }
}

async function readWebFileHandle(
  handle: WebFileHandle,
  webFileHandleId: string | undefined,
): Promise<WebFileHandlePdfPayload> {
  const permission = await ensureReadPermission(handle);
  if (!permission) {
    throw new WebFileHandleOpenError(
      "permissionDenied",
      "Browser file access was denied",
    );
  }
  try {
    return await readPickedWebFileHandle({ handle, webFileHandleId });
  } catch (err) {
    if (err instanceof DocumentOpenPolicyError) throw err;
    throw new WebFileHandleOpenError(
      "fileUnavailable",
      "Saved browser file handle could not be read",
      { cause: err },
    );
  }
}

export const __recentFileHandlesTest = {
  pickPdfForInsertionUsing,
  pickWebFilesUsing,
  readWebFileHandle,
  writeTextToHandle,
  touchWebFileHandle,
  db,
};

async function readPickedWebFileHandle({
  handle,
  webFileHandleId,
  requiredKind,
}: {
  handle: WebFileHandle;
  webFileHandleId?: string;
  requiredKind?: "pdf";
}): Promise<WebFileHandlePdfPayload> {
  const file = await handle.getFile();
  const kind = detectDocumentKind(file.name);
  if (requiredKind === "pdf" && kind !== "pdf") {
    throw new WebFileHandleOpenError(
      "notPdf",
      "The selected file is not a PDF",
    );
  }
  if (kind === "pdf") assertPdfWithinFileLimit(file.size);
  else if (kind) assertDocumentWithinFileLimit(kind, file.size);
  else if (file.size > MAX_PDF_BYTES) assertPdfWithinFileLimit(file.size);
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (kind === "docx") assertSafeDocxPackage(bytes);
  return {
    name: file.name,
    size: file.size,
    bytes,
    webFileHandleId,
  };
}

async function ensureReadPermission(handle: WebFileHandle): Promise<boolean> {
  return ensurePermission(handle, "read");
}

async function ensurePermission(
  handle: WebFileHandle,
  mode: WebFilePermissionMode,
): Promise<boolean> {
  const descriptor: WebFilePermissionDescriptor = { mode };
  if (handle.queryPermission) {
    const state = await handle.queryPermission(descriptor);
    if (state === "granted") return true;
  }
  if (!handle.requestPermission) return true;
  return (await handle.requestPermission(descriptor)) === "granted";
}

function isPickerAbort(err: unknown): boolean {
  return err instanceof DOMException && err.name === "AbortError";
}

function makeHandleId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}
