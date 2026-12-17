import type { HistoryEntry } from "../editor/store/store";
import { estimateJsonSize, type DraftModelRecord } from "./draftsDb";

// Cross-session undo: cap the persisted history at this many snapshots…
export const HISTORY_MAX_STEPS = 50;
// …and at this serialized size, whichever is hit first. The byte guard exists
// because snapshots are full-model copies: one overlay with a large inline
// payload (today: a signature dataUrl) repeats in every snapshot, so a single
// ~200 KB signature turns 50 steps into ~10 MB. Until images move to
// content-addressed blob references, the guard trades history depth for a
// bounded record instead of letting one draft eat the quota.
export const HISTORY_MAX_BYTES = 10 * 1024 * 1024;

// Serialized size of a history snapshot, cached by object identity.
//
// A HistoryEntry is immutable once pushed, but trimHistory re-measured up to
// HISTORY_MAX_STEPS (50) of them on EVERY autosave — a full JSON.stringify
// each — and autosave runs while the user types. With a signature dataUrl in
// the model (~200 KB, repeated in every snapshot) that was on the order of
// 10 MB of stringify per save, on the main thread, producing exactly the
// keystroke latency and ink-drawing jank you would expect on the documents
// where losing work matters most.
//
// A WeakMap keyed on the entry means an unchanged snapshot is measured once
// for its lifetime and collected with it; only the newest entry is ever new.
const historySizeCache = new WeakMap<object, number>();

function historyEntrySize(entry: HistoryEntry): number {
  const cached = historySizeCache.get(entry);
  if (cached !== undefined) return cached;
  const size = estimateJsonSize(entry);
  historySizeCache.set(entry, size);
  return size;
}

// One structured clone carries the current model and the entire history.
// An unchanged page list shared by those snapshots is stored only once.
// Compare references, since equal-looking copies can be distinct values.
// Only measure this on a browser quota failure.
export function sharedPageBytes({ model, history }: Pick<DraftModelRecord, "model" | "history">) {
  const copies = new Map([[model.pages, 1]]);
  for (const entry of history ?? []) {
    if ("pages" in entry) copies.set(entry.pages, (copies.get(entry.pages) ?? 0) + 1);
  }
  let bytes = 0;
  for (const [pages, count] of copies) {
    if (count > 1) bytes += estimateJsonSize(pages) * (count - 1);
  }
  return bytes;
}

// Keep the newest top-level history groups that fit within both limits;
// older groups fall off first. Returns the kept slice
// (still oldest-first) plus its serialized size for quota accounting.
export function trimHistory(history: readonly HistoryEntry[]): {
  history: HistoryEntry[];
  byteLength: number;
} {
  const kept: HistoryEntry[] = [];
  let total = 0;
  for (let i = history.length - 1; i >= 0; i -= 1) {
    if (kept.length >= HISTORY_MAX_STEPS) break;
    const entry = history[i];
    if (!entry) break;
    const size = historyEntrySize(entry);
    // An unserializable snapshot would also fail the IndexedDB write later;
    // dropping it (and everything older) beats poisoning the whole record.
    if (size === 0) break;
    if (total + size > HISTORY_MAX_BYTES) break;
    total += size;
    kept.push(entry);
  }
  kept.reverse();
  return { history: kept, byteLength: total };
}
