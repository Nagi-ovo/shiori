import type { DocumentModel, Overlay, TextFlowChain } from "../../pdf/model/types";
import type { HistoryEntry, OverlayBatchHistoryEntry } from "./store";

function cloneChains(chains: readonly TextFlowChain[]): TextFlowChain[] {
  return chains.map((chain) => ({
    ...chain,
    frames: chain.frames.map((frame) => ({ ...frame, rect: { ...frame.rect } })),
  }));
}

/** Deep enough for history snapshots: overlays and chains are copied, pages shared. */
export function cloneModel(m: DocumentModel): DocumentModel {
  return {
    pages: m.pages, // immutable; shared
    ...(m.formEdits?.length ? { formEdits: m.formEdits } : null),
    overlays: m.overlays.map((o) => ({
      ...o,
      ...("rect" in o ? { rect: { ...o.rect } } : null),
      ...("rects" in o ? { rects: o.rects.map((r) => ({ ...r })) } : null),
      ...("targetRects" in o
        ? { targetRects: o.targetRects.map((r) => ({ ...r })) }
        : null),
      ...("leader" in o && o.leader
        ? { leader: o.leader.map((point) => ({ ...point })) }
        : null),
      ...("coverRects" in o
        ? { coverRects: o.coverRects.map((r) => ({ ...r })) }
        : null),
      ...("paths" in o
        ? { paths: o.paths.map((path) => path.map((pt) => ({ ...pt }))) }
        : null),
      ...("thread" in o && o.thread
        ? { thread: o.thread.map((entry) => ({ ...entry })) }
        : null),
    })) as Overlay[],
    ...(m.flowChains ? { flowChains: cloneChains(m.flowChains) } : null),
  };
}

/** A commit patch over the current model; keys the patch omits carry over. */
export function mergeModel(prev: DocumentModel, next: Partial<DocumentModel>): DocumentModel {
  const flowChains = next.flowChains ?? prev.flowChains;
  const formEdits = next.formEdits ?? prev.formEdits;
  return {
    pages: next.pages ?? prev.pages,
    overlays: next.overlays ?? prev.overlays,
    ...(formEdits?.length ? { formEdits } : null),
    ...(flowChains ? { flowChains } : null),
  };
}

export function cloneOverlays(overlays: Overlay[]): Overlay[] {
  return cloneModel({ pages: [], overlays }).overlays;
}

export function isOverlayBatchHistoryEntry(
  entry: HistoryEntry,
): entry is OverlayBatchHistoryEntry {
  return "kind" in entry && entry.kind === "overlay-batch";
}

export function cloneHistoryEntry(entry: HistoryEntry): HistoryEntry {
  if (!isOverlayBatchHistoryEntry(entry)) return cloneModel(entry);
  return {
    ...entry,
    overlays: cloneOverlays(entry.overlays),
  };
}
