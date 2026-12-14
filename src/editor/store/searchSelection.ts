import type { StoreApi } from "zustand";
import type { SearchPanelEdge } from "../search/navigation";
import type { Store } from "./store";

type MatchHighlight = { pageId: string; charStart: number; charEnd: number };

export type SearchState = {
  searchMatchHighlight: MatchHighlight | null;
  // Navigation is transient. A restored highlight only repaints the match.
  pendingSearchReveal: MatchHighlight | null;
  searchPanelEdge: SearchPanelEdge;
};

export const initialSearch = {
  searchMatchHighlight: null,
  pendingSearchReveal: null,
  searchPanelEdge: "top",
} satisfies SearchState;

export type SearchActions = {
  setSearchMatchHighlight: (match: MatchHighlight | null) => void;
  revealSearchMatch: (match: MatchHighlight) => void;
  cancelSearchReveal: () => void;
  finishSearchReveal: (edge: SearchPanelEdge) => void;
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
      set({ ...initialSearch, searchMatchHighlight: match }),
    revealSearchMatch: (match) =>
      set({ searchMatchHighlight: match, pendingSearchReveal: match }),
    cancelSearchReveal: () => {
      if (get().pendingSearchReveal) set({ pendingSearchReveal: null });
    },
    finishSearchReveal: (edge) =>
      set({ pendingSearchReveal: null, searchPanelEdge: edge }),
  };
}
