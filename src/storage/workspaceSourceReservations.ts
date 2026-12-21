import { createWindowProtection } from "./draftProtection";
import type { WorkspaceTabMeta } from "./workspace";

/**
 * Workspace cache rows written for a document that is still opening.
 *
 * A dropped or mobile-picked file gets its cache row before parsing, but a tab
 * (or a recents entry) points at that row only once the open finishes, which
 * can wait on a password prompt indefinitely. The orphan sweep and quota
 * eviction treat these ids as protected until a tab or recent references the
 * row or the open gives it up. A reservation never released lives only for
 * this session; the next launch's sweep reclaims an abandoned row.
 *
 * Every window of the origin shares the rows, so each window also publishes
 * the rows it holds, its reservations and its tabs' cache rows, the way it
 * publishes its open drafts (draftProtection.ts). Another window's sweep keeps
 * them, a frozen window's included, while its entry lives.
 */
const reserved = new Set<string>();

/** Published entries' key prefix; other windows read it. */
export const WORKSPACE_SOURCE_KEY_PREFIX = "shiori:open-sources:v1:";

const crossWindow = createWindowProtection(WORKSPACE_SOURCE_KEY_PREFIX);
type TabSource = Pick<WorkspaceTabMeta, "source" | "workingCopyCacheId">;
let tabSources: () => readonly TabSource[] = () => [];

// Keep publishing the original opaque cache IDs for older app windows. A
// generated cache ID never contains ':'. Handles share the same heartbeat
// but are not cache rows and must never be passed to the orphan sweep.
const HANDLE_PREFIX = "web:";
const selections = new Set<Set<string>>();

export function workspaceCacheIdsForTab(tab: TabSource): string[] {
  const ids = new Set<string>();
  if (tab.source.type === "cache") ids.add(tab.source.id);
  if (tab.workingCopyCacheId) ids.add(tab.workingCopyCacheId);
  return Array.from(ids);
}

function heldIds(tab: TabSource): string[] {
  const ids = workspaceCacheIdsForTab(tab);
  if (tab.source.type === "webFileHandle") ids.push(HANDLE_PREFIX + tab.source.id);
  return ids;
}

export function workspaceSourceMembership(tabs: readonly TabSource[]): string {
  return tabs.flatMap(heldIds).sort().join("\0");
}

function openSources(): Set<string> {
  const ids = new Set(tabSources().flatMap(heldIds));
  for (const selection of selections) {
    for (const id of selection) ids.add(id);
  }
  return ids;
}

/** Publish before a handle is stored. Overlapping selections may share a file. */
export function reserveWebFileHandles() {
  const selection = new Set<string>();
  selections.add(selection);
  return {
    hold(id: string) {
      selection.add(HANDLE_PREFIX + id);
      crossWindow.republishOpenDrafts();
    },
    release() {
      selections.delete(selection);
      // Read the current workspace directly, even before React's next render.
      if (selection.size) crossWindow.republishOpenDrafts();
    },
  };
}

/** Snapshot for a single eviction pass, including files still opening. */
export function workspaceWebFileHandleIds(): ReadonlySet<string> {
  const handles = new Set<string>();
  for (const id of [...openSources(), ...crossWindow.otherWindowIds()]) {
    if (id.startsWith(HANDLE_PREFIX)) handles.add(id.slice(HANDLE_PREFIX.length));
  }
  return handles;
}

/** Removing a shortcut must not revoke an open tab's access to Save. */
export function workspaceSourceUse({
  cacheId,
  webFileHandleId,
}: {
  cacheId?: string;
  webFileHandleId?: string;
}): "here" | "elsewhere" | "unused" {
  const handle = webFileHandleId && HANDLE_PREFIX + webFileHandleId;
  const matches = (id: string) => id === cacheId || id === handle;
  const local = openSources();
  if ((cacheId && local.has(cacheId)) || (handle && local.has(handle))) return "here";
  return crossWindow.otherWindowIds().some(matches) ? "elsewhere" : "unused";
}

export function reserveWorkspaceSource(id: string): void {
  reserved.add(id);
  // At once: another window's sweep may run before the next beat.
  crossWindow.republishOpenDrafts();
}

export function releaseWorkspaceSource(id: string): void {
  if (reserved.delete(id)) crossWindow.republishOpenDrafts();
}

export function reservedWorkspaceSourceIds(): string[] {
  return [...reserved];
}

/**
 * Share this window's reservations, open files and edited copies until
 * the returned function runs.
 */
export function protectWorkspaceSources(provider: () => readonly TabSource[]): () => void {
  tabSources = provider;
  const stop = crossWindow.protectOpenDrafts(() => [...reserved, ...openSources()]);
  return () => {
    if (tabSources === provider) tabSources = () => [];
    stop();
  };
}

/** Republish immediately when the set of open sources changes. */
export function republishWorkspaceSources(): void {
  crossWindow.republishOpenDrafts();
}

/** Cache rows other live windows hold; their sweeps cannot see ours either. */
export function workspaceSourcesOfOtherWindows(): string[] {
  return crossWindow.otherWindowIds().filter((id) => !id.startsWith(HANDLE_PREFIX));
}
