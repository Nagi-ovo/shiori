// Local-only MRU list of recently opened documents. Backed by a single
// localStorage key so it survives refreshes but never leaves the device.
// On Tauri we also stash the absolute path so clicking a row reopens the
// exact file. On web, browsers that support the File System Access API
// store a small IndexedDB handle separately and keep only its ID here.
// Entries with neither path nor webFileHandleId nor cacheId cannot be reopened.

import {
  detectDocumentKind,
  isTextDocumentKind,
  sourceForPayload,
  type DocumentKind,
  type DocumentSource,
} from "../documents/types";
import { isQuotaExceededError } from "../storage/errors";

const KEY = "shiori:recent:v1";
const HISTORY_LIMIT = 8;

export type RecentEntry = {
  name: string;
  // PDF page count. 0 for Markdown/HTML, which have no page model — the
  // recent row shows the kind label instead of a page count for those.
  pages: number;
  size: number;
  savedAt: number;
  // Document kind. Absent on entries written before this field existed; treat
  // a missing value as "pdf" (the only kind recents used to record).
  kind?: DocumentKind;
  hash?: string;
  path?: string;
  webFileHandleId?: string;
  cacheId?: string;
  // Inserting pages produces a new PDF that the reader cannot reselect
  // from disk. An ordinary upload also has a cacheId but can be replaced.
  localPdf?: "merged";
  // A closed working copy still needs the same Save decision as an open
  // tab. Its hash describes the edit. Only sourceHash describes the original.
  textDirty?: boolean;
  sourceHash?: string;
  // JPEG data-URL of page 1 rendered at ~120 CSS px wide (2×). Captured
  // async after the PDF opens (see `attachRecentThumb`) so a fresh
  // entry lands in the list immediately and the thumbnail backfills.
  thumb?: string;
  // Short plain-text excerpt of a Markdown document, captured at record time.
  // The recents row renders it as a tiny Finder-style text thumbnail.
  textPreview?: string;
  // Capped raw HTML (scripts stripped) of an HTML document. The recents row
  // renders it in a scaled, sandboxed, remote-blocked iframe so the thumbnail
  // looks like the rendered page rather than its source text.
  htmlPreview?: string;
  // 0-based page index the user was on when they last navigated this
  // file. Restored on reopen so a long PDF resumes where the user left
  // off rather than snapping back to the cover.
  lastViewedPageIndex?: number;
};

export function recentEntryKey(
  entry: Pick<RecentEntry, "name" | "path" | "webFileHandleId" | "cacheId">,
): string {
  return entry.path ?? entry.webFileHandleId ?? entry.cacheId ?? entry.name;
}

type RecentLocation = Pick<RecentEntry, "kind" | "path" | "webFileHandleId" | "cacheId">;

// The file used for identity and write-back can be older than its local edits.
// A PDF (including a legacy untyped entry) still opens from its original source.
export function recentByteSource(entry: RecentLocation): DocumentSource {
  if (entry.kind && entry.kind !== "pdf" && entry.cacheId) {
    return { type: "cache", id: entry.cacheId };
  }
  return sourceForPayload(entry);
}

export function canReopenRecent({
  entry,
  access,
}: {
  entry: RecentLocation;
  access: {
    nativePaths: boolean;
    webFileHandles: boolean;
    workspaceSourceCache: boolean;
  };
}): boolean {
  switch (recentByteSource(entry).type) {
    case "cache": return access.workspaceSourceCache;
    case "path": return access.nativePaths;
    case "webFileHandle": return access.webFileHandles;
    case "ephemeral": return false;
  }
}

export function recentMatchesFile(
  entry: Pick<RecentEntry, "name" | "size" | "hash">,
  file: Pick<RecentEntry, "name" | "size" | "hash">,
): boolean {
  if (entry.hash && file.hash) return entry.hash === file.hash;
  return entry.name === file.name && entry.size === file.size;
}

// A damaged title or an unknown format can make a row impossible to open.
// Keep its cache reference in the same MRU slot until it is recovered or
// ages out. The cached bytes may be the only copy of the reader's work.
type StoredRow =
  | { kind: "document"; data: RecentEntry }
  | { kind: "unreadable"; data: Record<string, unknown> & { cacheId: string } };

function isRow(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

type RecentStorage =
  | { kind: "ready"; rows: Record<string, unknown>[] }
  | { kind: "unavailable" }
  | { kind: "damaged" };

function readRows(): RecentStorage {
  let raw: string | null;
  try {
    raw = localStorage.getItem(KEY);
  } catch {
    return { kind: "unavailable" };
  }
  if (raw === null) return { kind: "ready", rows: [] };
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? { kind: "ready", rows: parsed.filter(isRow) }
      : { kind: "damaged" };
  } catch {
    return { kind: "damaged" };
  }
}

function identifier(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function nonNegativeInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined;
}

function documentKind({ kind, name }: { kind: unknown; name: string }) {
  // Original v1 PDFs predate the kind field, even those without a suffix.
  switch (kind) {
    case undefined:
    case "pdf":
    case "markdown":
    case "html":
    case "docx":
      return kind;
    default:
      return detectDocumentKind(name);
  }
}

// Covers are inline raster images. A URL in local storage must never turn
// into a request just because Home or the tab switcher was opened.
function cover(value: unknown): string | undefined {
  return typeof value === "string" &&
    /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(value)
    ? value
    : undefined;
}

function textSaveState(row: Record<string, unknown>) {
  if (typeof row.textDirty !== "boolean") return {};
  const hash = row.sourceHash;
  return {
    textDirty: row.textDirty,
    sourceHash: typeof hash === "string" && /^[a-f0-9]{64}$/.test(hash) ? hash : undefined,
  };
}

function readIndex(): StoredRow[] | undefined {
  const stored = readRows();
  // A new visit can start a fresh list after a parse failure. Never write
  // over a potentially intact list when the browser just denied the read.
  if (stored.kind === "unavailable") return undefined;
  if (stored.kind === "damaged") return [];
  return parseIndex(stored.rows);
}

function parseIndex(input: Record<string, unknown>[]): StoredRow[] {
  const rows: StoredRow[] = [];
  for (const row of input) {
    const cacheId = identifier(row.cacheId);
    const name = identifier(row.name);
    const kind = name ? documentKind({ kind: row.kind, name }) : null;
    if (!name || kind === null) {
      if (cacheId) rows.push({ kind: "unreadable", data: { ...row, cacheId } });
      continue;
    }
    rows.push({
      kind: "document",
      data: {
        name,
        kind,
        cacheId,
        localPdf:
          cacheId && (kind === "pdf" || kind === undefined) && row.localPdf === "merged"
            ? "merged"
            : undefined,
        pages: nonNegativeInteger(row.pages) ?? 0,
        size: nonNegativeInteger(row.size) ?? 0,
        savedAt: nonNegativeInteger(row.savedAt) ?? 0,
        path: identifier(row.path),
        webFileHandleId: identifier(row.webFileHandleId),
        hash: identifier(row.hash),
        ...(cacheId && kind && isTextDocumentKind(kind) ? textSaveState(row) : {}),
        lastViewedPageIndex: nonNegativeInteger(row.lastViewedPageIndex),
        thumb: cover(row.thumb),
        textPreview: typeof row.textPreview === "string" ? row.textPreview : undefined,
        htmlPreview: typeof row.htmlPreview === "string" ? row.htmlPreview : undefined,
      },
    });
  }
  return rows;
}

// History can rotate. Its references to local work also keep the
// underlying bytes alive during workspace cleanup. An older text copy
// attached to a file may predate the unsaved flag, just as on reopen.
export function hasLocalWork(entry: RecentEntry): boolean {
  if (!entry.cacheId) return false;
  if (entry.kind && isTextDocumentKind(entry.kind)) {
    return entry.textDirty ?? Boolean(entry.path || entry.webFileHandleId);
  }
  return entry.localPdf === "merged";
}

function writeIndex(rows: StoredRow[]): boolean {
  let ordinary = 0;
  const kept = rows.filter((row) => {
    if (row.kind === "document" && hasLocalWork(row.data)) return true;
    ordinary++;
    return ordinary <= HISTORY_LIMIT;
  });
  const write = (previewCount: number) => {
    const entries = kept.map(({ data }, index) => index < previewCount
      ? data
      : { ...data, thumb: undefined, textPreview: undefined, htmlPreview: undefined });
    localStorage.setItem(KEY, JSON.stringify(entries));
  };
  try {
    write(HISTORY_LIMIT);
  } catch (error) {
    if (!isQuotaExceededError(error)) return false;
    // Retry without previews. A failure leaves the old index intact and
    // tells the workspace to keep the edited tab open.
    try {
      write(0);
    } catch {
      return false;
    }
  }
  for (const refresh of recentReaders) refresh();
  return true;
}

const recentReaders = new Set<() => void>();

export type RecentVisit = { entry: RecentEntry; needsAccess: boolean };

// One Home visit owns its snapshot. The browser sends storage events to
// other windows only. Re-read after subscribing and on successful writes.
export function createRecentFeed() {
  let snapshot: RecentVisit[] | null = null;
  const listeners = new Set<() => void>();
  const publish = (next: RecentVisit[] | null) => {
    snapshot = next;
    for (const listener of listeners) listener();
  };
  function reload() {
    const stored = readRows();
    if (stored.kind !== "ready") return publish(null);
    const denied = snapshot?.filter((item) => item.needsAccess);
    publish(parseIndex(stored.rows).flatMap((row) => {
      if (row.kind !== "document") return [];
      const entry = row.data;
      const needsAccess = denied?.some(({ entry: current }) => sameRevision({ entry, current })) ?? false;
      return [{ entry, needsAccess }];
    }));
  }
  function onStorage(event: StorageEvent) {
    if (event.key === KEY || event.key === null) reload();
  }
  reload();
  return {
    getSnapshot: () => snapshot,
    reload,
    markAccess({ entry, needsAccess }: RecentVisit) {
      if (!snapshot) return;
      publish(snapshot.map((item) => sameRevision({ entry, current: item.entry })
        ? { ...item, needsAccess }
        : item));
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      if (listeners.size === 1) {
        recentReaders.add(reload);
        globalThis.window?.addEventListener("storage", onStorage);
        reload();
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size !== 0) return;
        recentReaders.delete(reload);
        globalThis.window?.removeEventListener("storage", onStorage);
      };
    },
  };
}

export function getRecent(): RecentEntry[] {
  return (readIndex() ?? []).flatMap((row) =>
    row.kind === "document" ? [row.data] : [],
  );
}

/**
 * All stored sources, including entries Home cannot show. When membership
 * is unknown, cleanup must wait for a later read before deleting anything.
 */
export function recentSourceIds(field: "cacheId" | "webFileHandleId"): ReadonlySet<string> | undefined {
  const stored = readRows();
  if (stored.kind !== "ready") return undefined;
  const ids = new Set<string>();
  for (const row of stored.rows) {
    const id = identifier(row[field]);
    if (id) ids.add(id);
  }
  return ids;
}

type NewEntry = Omit<RecentEntry, "savedAt">;

type RecentChange =
  | { kind: "visit"; entry: NewEntry }
  | { kind: "relocate"; entry: NewEntry; previous: RecentEntry }
  | { kind: "revision"; entry: NewEntry; previousCacheId: string };

type LinkedEdit = {
  entry: NewEntry;
  previousCacheId?: string;
};

// A path or handle names a file, not the version being edited. Only the
// editor whose last published copy is still here may advance that version.
// A second window can publish its own independent copy using the ordinary
// cache-only history rules. It carries no authority over the original.
export function recordLinkedText({ entry, previousCacheId }: LinkedEdit): boolean {
  const rows = readIndex();
  if (!rows) return false;
  const current = rows.find((row) =>
    row.kind === "document" && (entry.path
      ? row.data.path === entry.path
      : entry.webFileHandleId && row.data.webFileHandleId === entry.webFileHandleId),
  );
  const linked = current?.kind === "document" ? current.data : undefined;
  const synced = !entry.textDirty && entry.hash && entry.hash === entry.sourceHash;
  if (
    linked && hasLocalWork(linked) &&
    linked.cacheId !== entry.cacheId && linked.cacheId !== previousCacheId &&
    !(synced && entry.hash === linked.hash)
  ) {
    if (!entry.cacheId) return true;
    // A clean visit has no work to preserve. After an explicit save still
    // clear the unsaved marker on an independent copy we already published.
    if (synced && !rows.some((row) =>
      row.kind === "document" && !row.data.path && !row.data.webFileHandleId &&
      row.data.cacheId === previousCacheId,
    )) return true;
    entry = { ...entry, path: undefined, webFileHandleId: undefined, sourceHash: undefined };
  }
  return remember(previousCacheId
    ? { kind: "revision", entry, previousCacheId, rows }
    : { kind: "visit", entry, rows });
}

function remember(change: RecentChange & { rows?: StoredRow[] }): boolean {
  const rows = change.rows ?? readIndex();
  if (!rows) return false;
  const { entry } = change;
  const key = recentEntryKey(entry);
  let replaces = change.kind === "relocate" ? change.previous : undefined;
  const oldKey = replaces && recentEntryKey(replaces);
  let previous: RecentEntry | undefined;
  const rest: StoredRow[] = [];
  for (const row of rows) {
    if (row.kind === "unreadable") {
      if (row.data.cacheId !== entry.cacheId) rest.push(row);
      continue;
    }
    const current = recentEntryKey(row.data);
    if (current === key) {
      previous ??= row.data;
    } else if (
      change.kind === "revision" && current === change.previousCacheId &&
      !row.data.path && !row.data.webFileHandleId && row.data.cacheId === current &&
      (row.data.kind ?? "pdf") === (entry.kind ?? "pdf")
    ) {
      // A second window can still edit the older source. If it has already
      // left the index, that edit adds its own copy alongside the first.
      replaces = row.data;
    } else if (current !== oldKey) rest.push(row);
  }
  const data: RecentEntry = {
    ...entry,
    savedAt: Date.now(),
    localPdf: entry.localPdf ?? (
      previous && previous.cacheId === entry.cacheId && previous.hash === entry.hash
        ? previous.localPdf : undefined
    ),
    // Reopening renders a fresh cover. Replacing a stale source can keep it.
    thumb: entry.thumb ?? (replaces && (previous?.thumb ?? replaces.thumb)),
    lastViewedPageIndex:
      entry.lastViewedPageIndex ?? previous?.lastViewedPageIndex ?? replaces?.lastViewedPageIndex,
  };
  return writeIndex([{ kind: "document", data }, ...rest]);
}

export function recordRecent(entry: NewEntry): boolean {
  return remember({ kind: "visit", entry });
}

export function replaceRecent(
  previous: RecentEntry | Extract<DocumentSource, { type: "cache" }>,
  entry: NewEntry,
): boolean {
  return "type" in previous
    ? remember({ kind: "revision", entry, previousCacheId: previous.id })
    : remember({ kind: "relocate", entry, previous });
}

/**
 * Persist the app-local PDF produced by a page merge as a real reopen anchor.
 *
 * The first merge keeps the original path/file-handle recent and adds a cached
 * working document beside it. Later merges replace that derived entry instead
 * of keeping obsolete whole-PDF copies.
 */
export function recordMergedPdfRecent(
  entry: NewEntry & { cacheId: string },
  previousCacheId?: string,
): boolean {
  const merged = { ...entry, localPdf: "merged" } satisfies NewEntry;
  return previousCacheId
    ? replaceRecent({ type: "cache", id: previousCacheId }, merged)
    : recordRecent(merged);
}

// Delayed page and cover updates must never resurrect a removed file.
function changeRecent({
  key,
  update,
}: {
  key: string;
  update: (entry: RecentEntry) => RecentEntry;
}): void {
  let changed = false;
  const rows = (readIndex() ?? []).map<StoredRow>((row) => {
    if (row.kind !== "document" || recentEntryKey(row.data) !== key) return row;
    const data = update(row.data);
    if (data !== row.data) changed = true;
    return { kind: "document", data };
  });
  if (changed) writeIndex(rows);
}

export function updateRecentLastPage(key: string, index: number): void {
  changeRecent({
    key,
    update: (entry) => entry.lastViewedPageIndex === index
      ? entry
      : { ...entry, lastViewedPageIndex: index },
  });
}

export function getRecentLastPage(key: string): number | undefined {
  return getRecent().find((entry) => recentEntryKey(entry) === key)?.lastViewedPageIndex;
}

export function hasRecentEntry(
  entry: Pick<RecentEntry, "name" | "path" | "webFileHandleId" | "cacheId">,
): boolean {
  const key = recentEntryKey(entry);
  return getRecent().some((candidate) => recentEntryKey(candidate) === key);
}

export function attachRecentThumb(key: string, thumb: string): void {
  changeRecent({ key, update: (entry) => ({ ...entry, thumb }) });
}

// A Home row can outlive its source. Reopening the same bytes in another
// window can refresh the visit time, page and preview without changing
// what the reader agreed to open or remove.
function sameRevision({ entry, current }: { entry: RecentEntry; current: RecentEntry }): boolean {
  return entry.name === current.name && entry.kind === current.kind &&
    entry.size === current.size && entry.path === current.path &&
    entry.webFileHandleId === current.webFileHandleId && entry.cacheId === current.cacheId &&
    entry.localPdf === current.localPdf && entry.textDirty === current.textDirty &&
    entry.sourceHash === current.sourceHash && entry.hash === current.hash &&
    (entry.hash !== undefined || entry.savedAt === current.savedAt);
}

type Located =
  | { kind: "current"; rows: StoredRow[]; index: number }
  | { kind: "changed" }
  | { kind: "unavailable" };

function locate(entry: RecentEntry): Located {
  const stored = readRows();
  if (stored.kind !== "ready") return { kind: "unavailable" };
  const rows = parseIndex(stored.rows);
  const key = recentEntryKey(entry);
  const index = rows.findIndex((row) =>
    row.kind === "document" && recentEntryKey(row.data) === key,
  );
  const row = rows[index];
  if (row?.kind !== "document" || !sameRevision({ entry, current: row.data })) {
    return { kind: "changed" };
  }
  return { kind: "current", rows, index };
}

export function recentStatus(entry: RecentEntry): Located["kind"] {
  return locate(entry).kind;
}

export function forgetRecent(entry: RecentEntry): "removed" | "changed" | "unavailable" {
  const located = locate(entry);
  if (located.kind !== "current") return located.kind;
  const { rows, index } = located;
  rows.splice(index, 1);
  return writeIndex(rows) ? "removed" : "unavailable";
}
