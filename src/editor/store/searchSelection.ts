import type { StoreApi } from "zustand";
import type { Store } from "./store";

type MatchHighlight = { pageId: string; charStart: number; charEnd: number };

export type SearchState = {
  searchMatchHighlight: MatchHighlight | null;
  // Navigation is transient. A restored highlight only repaints the match.
  pendingSearchReveal: MatchHighlight | null;
};

export type SearchActions = {
  setSearchMatchHighlight: (match: MatchHighlight | null) => void;
  revealSearchMatch: (match: MatchHighlight) => void;
  cancelSearchReveal: () => void;
};

export function searchActions({
  set,
  get,
}: {
  set: StoreApi<Store>["setState"];
  get: StoreApi<Store>["getState"];
}): SearchActions {
  return {
    setSearchMatchHighlight: (match) =>
      set({ searchMatchHighlight: match, pendingSearchReveal: null }),
    revealSearchMatch: (match) =>
      set({ searchMatchHighlight: match, pendingSearchReveal: match }),
    cancelSearchReveal: () => {
      if (get().pendingSearchReveal) set({ pendingSearchReveal: null });
    },
  };
}
