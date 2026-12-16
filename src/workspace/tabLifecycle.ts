import { publishTextRecent } from "./tabSources";
import type { WorkspaceRuntimeTab } from "./types";
import type { NavigationClaim, WorkspaceStore } from "./workspaceStore";

/**
 * Switching to and closing workspace tabs.
 *
 * Both flows await persistence (text write-back, the PDF draft) before they
 * change what is on screen, and anything can happen during those awaits: the
 * reader clicks another tab, a queued close runs, an open lands. So both
 * re-read the store after every await and never publish a snapshot taken
 * before it. Side effects outside the workspace go through ports so the flows
 * can be tested with fakes. See docs/PLAN-APP-ARCHITECTURE-2026-09.md.
 */

type Tab = WorkspaceRuntimeTab;

export type TabActivation =
  | { kind: "navigate"; target: Tab | null }
  | { kind: "reuse"; target: Tab; claim: NavigationClaim };

type ApplyActivation = (activation: TabActivation) => void | Promise<void>;

export type ActivateTabPorts = {
  store: WorkspaceStore;
  flushTextSources: (tabId: string | undefined) => Promise<void>;
  /** Persists the visible PDF; false means it could not, so stay put. */
  persistActivePdf: () => Promise<boolean>;
  clearPasswordPrompt: () => void;
  clearError: () => void;
  applyActivation: ApplyActivation;
  setTransitioning: (transitioning: boolean) => void;
  /** The text tab being left could not be saved; the switch did not happen. */
  reportTextSaveFailed: (leaving: Tab | undefined, error: unknown) => void;
};

type ActivateRequest = { tabId: string; ports: ActivateTabPorts } & (
  | { kind: "navigate" }
  | { kind: "reuse"; claim: NavigationClaim }
);

export async function activateTab(request: ActivateRequest): Promise<void> {
  const { kind, tabId, ports } = request;
  const { store } = ports;
  // Even a click on the current tab supersedes in-flight opens. Intake
  // already claimed its selection before it discovered the existing tab.
  const claim = kind === "reuse"
    ? request.claim
    : store.getState().claimNavigation();
  const target = store.getState().tabs.find((tab) => tab.id === tabId);
  if (!target || tabId === store.getState().activeTabId) return;
  ports.setTransitioning(true);
  try {
    const leavingId = store.getState().activeTabId;
    try {
      await ports.flushTextSources(leavingId ?? undefined);
    } catch (error) {
      // Stay on the edit, like close and home do; the tab click discards
      // this promise, so a rejection would leave the reader with no reason.
      ports.reportTextSaveFailed(
        store.getState().tabs.find((tab) => tab.id === leavingId),
        error,
      );
      return;
    }
    if (!(await ports.persistActivePdf())) return;
    // The reader's latest choice wins, not whichever flow finishes last.
    if (!claim.ownsForeground()) return;
    // The tab may have been closed or rewritten while the flushes ran.
    const freshTarget = store.getState().tabs.find((tab) => tab.id === tabId);
    if (!freshTarget) return;
    if (kind === "navigate") ports.clearPasswordPrompt();
    ports.clearError();
    if (kind === "reuse") {
      // The next file waits for this restore or its password request. The
      // visible swap ends synchronously, just as it does on a tab click.
      return ports.applyActivation({ kind, target: freshTarget, claim });
    }
    void ports.applyActivation({ kind, target: freshTarget });
  } finally {
    ports.setTransitioning(false);
  }
}

export type GoHomePorts = {
  store: WorkspaceStore;
  /**
   * Persists the document on screen (PDF draft or text write-back) and
   * reports its own failure; false means stay on it.
   */
  persistActive: () => Promise<boolean>;
  /** See CloseTabPorts.recordTextRecent. */
  recordTextRecent: (tab: Tab) => boolean;
  reportTextSaveFailed: () => void;
  clearPasswordPrompt: () => void;
  applyActivation: ApplyActivation;
};

/**
 * Leaves the documents for the home screen. Tabs stay open and resident; only
 * the screen changes.
 */
export async function goHome(ports: GoHomePorts): Promise<void> {
  const { store } = ports;
  const claim = store.getState().claimNavigation();
  if (store.getState().activeTabId) {
    if (!(await ports.persistActive())) return;
    if (!claim.ownsForeground()) return;
    // The landing lists recents, so every open text tab must be reachable
    // from there. PDFs record on open with their real page count.
    let recorded = true;
    for (const tab of store.getState().tabs) {
      if (!publishTextRecent({ store, tab, record: ports.recordTextRecent })) recorded = false;
    }
    if (!recorded) {
      ports.reportTextSaveFailed();
      return;
    }
    ports.clearPasswordPrompt();
  }
  void ports.applyActivation({ kind: "navigate", target: null });
}

export type CloseTabPorts = {
  store: WorkspaceStore;
  flushTextSources: (tabId: string) => Promise<void>;
  /**
   * Records a text document in recents; true for anything that needs no
   * record. False means there is no way back to its unsaved text, so the
   * close must stop.
   */
  recordTextRecent: (tab: Tab) => boolean;
  /** Cancels pending text write-back timers and bookkeeping for the tab. */
  discardTextSourceState: (tabId: string) => void;
  flushActiveDraft: () => Promise<void>;
  activeNeedsExport: () => boolean;
  inactiveNeedsExport: (tab: Tab) => boolean;
  /** The engine's document on screen, captured before the tab list changes. */
  captureActiveDocument: (tabId: string) => unknown;
  releaseCaches: (tab: Tab, remaining: Tab[]) => void;
  releaseRuntime: (tab: Tab, activeDocument: unknown) => Promise<void>;
  reportTextSaveFailed: (tab: Tab, error?: unknown) => void;
  reportDraftSaveFailed: (tab: Tab, error: unknown) => void;
  reportClosedUnexported: (tab: Tab) => void;
  clearPasswordPrompt: () => void;
  applyActivation: ApplyActivation;
};

type Snapshot = {
  tabs: Tab[];
  activeTabId: string | null;
  index: number;
  closing: Tab | undefined;
};

function snapshot(store: WorkspaceStore, tabId: string): Snapshot {
  const { tabs, activeTabId } = store.getState();
  const index = tabs.findIndex((tab) => tab.id === tabId);
  return { tabs, activeTabId, index, closing: tabs[index] };
}

export type CloseTabOptions = {
  /**
   * The reader discarded the active copy, refused for another window's newer
   * draft (useDraftSync.discardRefusedEdits): none of it was kept.
   */
  changesDiscarded?: boolean;
};

/** Closes one tab. Callers serialize calls (App queues them). */
export async function closeTab(
  tabId: string,
  ports: CloseTabPorts,
  options: CloseTabOptions = {},
): Promise<void> {
  const { store } = ports;
  let current = snapshot(store, tabId);
  if (!current.closing) return;

  if (current.closing.kind === "markdown" || current.closing.kind === "html") {
    try {
      await ports.flushTextSources(tabId);
    } catch (error) {
      ports.reportTextSaveFailed(current.closing, error);
      return;
    }
    // The flush may replace a browser/file-handle source with the freshly
    // written cache entry. Re-read before recording recents or deciding which
    // cache is still referenced.
    current = snapshot(store, tabId);
    if (!current.closing) return;
    if (!ports.recordTextRecent(current.closing)) {
      ports.reportTextSaveFailed(current.closing);
      return;
    }
  }

  ports.discardTextSourceState(tabId);
  if (tabId === current.activeTabId && current.closing.kind === "pdf") {
    try {
      await ports.flushActiveDraft();
    } catch (error) {
      ports.reportDraftSaveFailed(current.closing, error);
      return;
    }
    // The flush yields to tab activation and queued close clicks. Never
    // publish the pre-flush snapshot after another transition changed it.
    current = snapshot(store, tabId);
    if (!current.closing) return;
    // A draft is not an exported PDF. Closing with unexported changes is
    // allowed; the cue says reopening restores the draft and exporting is what
    // produces a shareable file. A discarded copy has no draft to reopen.
    if (!options.changesDiscarded && ports.activeNeedsExport()) {
      ports.reportClosedUnexported(current.closing);
    }
  } else if (
    current.closing.kind === "pdf" &&
    ports.inactiveNeedsExport(current.closing)
  ) {
    ports.reportClosedUnexported(current.closing);
  }

  const { closing, activeTabId, index } = current;
  const wasActive = tabId === activeTabId;
  const activeDocument =
    wasActive && closing.kind === "pdf"
      ? ports.captureActiveDocument(tabId)
      : null;
  const remaining = current.tabs.filter((tab) => tab.id !== tabId);
  ports.releaseCaches(closing, remaining);
  store.setState({ tabs: remaining });
  if (wasActive) {
    // The neighbour goes on screen in the same tick the tab leaves the list.
    // Releasing the runtime waits on IndexedDB for several frames; until then
    // the screen would point at a tab that no longer exists and show home.
    const next = remaining[Math.min(index, remaining.length - 1)] ?? null;
    ports.clearPasswordPrompt();
    // A suspended next tab gets the same empty loading boundary as an explicit
    // tab click, and loads the same way (planTabActivation's last step).
    void ports.applyActivation({ kind: "navigate", target: next });
  }
  await ports.releaseRuntime(closing, activeDocument);
}
