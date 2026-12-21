import { draftContentHash, isHashOnlyDraftId } from "./draftIdentity";

/**
 * Drafts the LRU sweep must keep: those of documents open in workspace tabs,
 * resident or not, in this window or any other window of the same origin. A
 * tab that never suspended has no runtime-session copy, so evicting its draft
 * would reopen it after a restart without its edits. The workspace registers
 * the provider; storage cannot import the workspace.
 *
 * Every window shares one IndexedDB, so window B's quota sweep can reach the
 * drafts window A has open. Each window therefore publishes its open ids to
 * localStorage under its own session key, and checks the other windows' keys.
 * localStorage, not an IndexedDB table, because the sweep asks synchronously,
 * row by row. A window that crashes cannot remove its key, so entries carry a
 * heartbeat time and expire. The expiry is 20 beats: browsers throttle timers
 * in hidden tabs (Chrome to about once a minute), and a live but throttled
 * window must not lapse. A crashed window pins its drafts for at most that
 * long. A window publishes at once when it registers, whenever its set of
 * open drafts changes, and whenever the reader leaves it (blur, hidden).
 *
 * A frozen tab (Chrome, mobile browsers) runs no timers at all yet is still
 * open, so a lapsed heartbeat alone cannot tell it from a crash. Where Web
 * Locks exist, each registered window holds a lock named after its key until
 * it unregisters or dies, and an expired entry whose lock is held still
 * counts. Lock state is read asynchronously and cached at each publish; the
 * sweep asks synchronously. Until this window's first answer arrives, an
 * expired entry still counts (a window opened after another froze must not
 * take it for crashed), and expired entries are removed only after an answer.
 * An answer speaks only for entries published before it was asked: a window
 * that froze holding an old answer must not take a newer window for crashed
 * while its fresh query is pending.
 *
 * The same machinery, under another key prefix, publishes the workspace cache
 * rows each window holds (workspaceSourceReservations.ts).
 */

const KEY_PREFIX = "shiori:open-drafts:v1:";
const HEARTBEAT_MS = 15_000;
const EXPIRY_MS = 20 * HEARTBEAT_MS;

export type DraftProtectionDeps = {
  /** May throw (storage blocked) or return null (no storage). */
  storage: () => Storage | null;
  /** Wall-clock milliseconds: entries are compared across windows. */
  now: () => number;
  setTimeout: (run: () => void, ms: number) => number;
  clearTimeout: (handle: number) => void;
  /** Receives blur, visibilitychange, pagehide and pageshow. */
  target: EventTarget | null;
  sessionId: string;
  /** navigator.locks; null where absent (insecure origins), heartbeat only. */
  locks: Locks | null;
  /** Namespace of the published entries; open drafts by default. */
  keyPrefix?: string;
};

type Locks = {
  request(name: string, callback: () => Promise<void>): Promise<unknown>;
  query(): Promise<{ held?: { name?: string }[] }>;
};

type Entry = { at: number; ids: string[] };
type Registration = { key: string; raw: string; entry: Entry | null };
export type DraftProtection =
  | { kind: "unavailable" }
  | { kind: "ready"; protectedIds: ReadonlySet<string> };

function parseEntry(raw: string): Entry | null {
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object" || !("at" in value) || !("ids" in value)) return null;
    const { at, ids } = value;
    if (typeof at !== "number" || !Number.isFinite(at)) return null;
    if (!Array.isArray(ids) || !ids.every(id => typeof id === "string")) return null;
    return { at, ids };
  } catch {
    return null;
  }
}

function equalProtection(a: DraftProtection | undefined, b: DraftProtection): boolean {
  if (!a || a.kind !== b.kind) return false;
  if (a.kind === "unavailable" || b.kind === "unavailable") return true;
  return a.protectedIds.size === b.protectedIds.size &&
    [...a.protectedIds].every(id => b.protectedIds.has(id));
}

export function createDraftProtection(deps: DraftProtectionDeps) {
  const keyPrefix = deps.keyPrefix ?? KEY_PREFIX;
  const ownKey = keyPrefix + deps.sessionId;
  let openDraftIds: () => Iterable<string> = () => [];
  let phase: "stopped" | "active" | "away" = "stopped";
  let timer: number | null = null;
  let releaseLock: (() => void) | null = null;
  const listeners = new Set<(state: DraftProtection) => void>();
  let lockedKeys = new Set<string>();
  let lockedKeysAt = Number.NEGATIVE_INFINITY;
  let locksKnown = deps.locks === null;
  let nextQuery = 0;
  let answeredQuery = 0;

  function storage(): Storage | null {
    try {
      return deps.storage();
    } catch {
      return null;
    }
  }

  function registrations(): Registration[] | null {
    const store = storage();
    if (!store) return null;
    try {
      const rows: Registration[] = [];
      const count = store.length;
      for (let i = 0; i < count; i++) {
        const key = store.key(i);
        if (key === null) return null;
        if (!key.startsWith(keyPrefix) || key === ownKey) continue;
        const raw = store.getItem(key);
        if (raw === null) return null;
        rows.push({ key, raw, entry: parseEntry(raw) });
      }
      return store.length === count ? rows : null;
    } catch {
      return null;
    }
  }

  function isLive({ key, entry }: Registration): boolean {
    return !!entry && (Math.abs(deps.now() - entry.at) < EXPIRY_MS ||
      !locksKnown || lockedKeys.has(key) ||
      (deps.locks !== null && entry.at >= lockedKeysAt));
  }

  // An expired row can belong to a frozen tab. An unreadable row or a
  // held lock with no registration can also be an active reader. The
  // latter two cannot prove that any particular draft is safe to delete.
  function readProtection(): DraftProtection {
    const rows = registrations();
    if (!rows || !locksKnown) return { kind: "unavailable" };
    const owners = new Set(lockedKeys);
    const protectedIds = new Set<string>();
    function include(id: string) {
      protectedIds.add(id);
      protectedIds.add(draftContentHash(id));
    }
    for (const id of openDraftIds()) include(id);
    for (const row of rows) {
      if (!row.entry) return { kind: "unavailable" };
      owners.delete(row.key);
      if (isLive(row)) row.entry.ids.forEach(include);
    }
    return owners.size ? { kind: "unavailable" } : { kind: "ready", protectedIds };
  }

  function otherWindowIds(): string[] {
    return (registrations() ?? []).flatMap(row => isLive(row) && row.entry ? row.entry.ids : []);
  }

  function holdLock(): void {
    const locks = deps.locks;
    if (!locks || releaseLock) return;
    // Resolvable before the grant, so a stop() that wins the race still frees it.
    const held = new Promise<void>((resolve) => (releaseLock = resolve));
    try {
      locks.request(ownKey, () => held).catch(() => undefined);
    } catch {
      // No lock: this window is heartbeat-only for the others.
    }
  }

  // A query speaks only for registrations we had seen when it started.
  // Compare the exact value again before removing even an expired key.
  function sweepExpired(rows: Registration[]): void {
    const store = storage();
    if (!store) return;
    try {
      for (const row of rows) {
        if (isLive(row) || lockedKeys.has(row.key)) continue;
        if (!row.entry && !deps.locks) continue;
        if (store.getItem(row.key) === row.raw) store.removeItem(row.key);
      }
    } catch {
      // A later heartbeat can retry. A failed read still blocks cleanup.
    }
  }

  function announce(): DraftProtection {
    const state = readProtection();
    for (const receive of listeners) receive(state);
    return state;
  }

  async function refreshProtection(): Promise<DraftProtection> {
    const rows = registrations();
    const locks = deps.locks;
    if (locks) {
      const query = ++nextQuery;
      const askedAt = deps.now();
      try {
        const snapshot = await locks.query();
        if (query < answeredQuery) return readProtection();
        answeredQuery = query;
        const names = (snapshot.held ?? []).flatMap(lock => lock.name ?? []);
        lockedKeys = new Set(names.filter(name => name.startsWith(keyPrefix) && name !== ownKey));
        lockedKeysAt = askedAt;
        locksKnown = true;
      } catch {
        if (query < answeredQuery) return readProtection();
        answeredQuery = query;
        locksKnown = false;
        return announce();
      }
    }
    if (rows) sweepExpired(rows);
    return announce();
  }

  // The visible file list is a review of specific versions. Keep open
  // status live separately so a heartbeat never replaces that review.
  function watchProtection(receive: (state: DraftProtection) => void): () => void {
    let previous: DraftProtection | undefined;
    function update(state: DraftProtection) {
      if (equalProtection(previous, state)) return;
      previous = state;
      receive(state);
    }
    function check(event: Event) {
      if ("key" in event && typeof event.key === "string" && !event.key.startsWith(keyPrefix)) return;
      void refreshProtection();
    }
    listeners.add(update);
    deps.target?.addEventListener("storage", check);
    deps.target?.addEventListener("focus", check);
    void refreshProtection();
    return () => {
      listeners.delete(update);
      deps.target?.removeEventListener("storage", check);
      deps.target?.removeEventListener("focus", check);
    };
  }

  function publish(): void {
    if (phase !== "active") return;
    const store = storage();
    if (store) {
      try {
        store.setItem(ownKey, JSON.stringify({ at: deps.now(), ids: [...openDraftIds()] }));
      } catch {
        // With a held lock, a missing entry means unknown membership.
        // Do not let an earlier list count as a successful publication.
        if (releaseLock) {
          try {
            store.removeItem(ownKey);
          } catch {
            // Storage is inaccessible in this window.
          }
        }
      }
    }
    void refreshProtection();
  }

  function withdraw(): void {
    if (timer !== null) deps.clearTimeout(timer);
    timer = null;
    try {
      storage()?.removeItem(ownKey);
    } catch {
      // An entry left behind expires on its own.
    }
  }

  function beat(): void {
    if (phase !== "active") return;
    publish();
    timer = deps.setTimeout(beat, HEARTBEAT_MS);
  }

  // Chrome can deliver visibilitychange after pagehide on reload. A late
  // publish would make the new page see a second owner until expiry.
  function onPageHide() {
    phase = "away";
    releaseLock?.();
    releaseLock = null;
    withdraw();
  }

  function onPageShow() {
    if (phase !== "away") return publish();
    phase = "active";
    holdLock();
    beat();
  }

  function listen(on: boolean): void {
    const t = deps.target;
    if (!t) return;
    const method = on ? t.addEventListener.bind(t) : t.removeEventListener.bind(t);
    method("blur", publish);
    method("visibilitychange", publish);
    method("pageshow", onPageShow);
    method("pagehide", onPageHide);
  }

  function stop(): void {
    if (phase !== "stopped") listen(false);
    phase = "stopped";
    releaseLock?.();
    releaseLock = null;
    withdraw();
  }

  function anyOpen(match: (openId: string) => boolean): boolean {
    for (const openId of openDraftIds()) if (match(openId)) return true;
    return otherWindowIds().some(match);
  }

  return {
    readProtection,
    refreshProtection,
    watchProtection,
    otherWindowIds,

    protectOpenDrafts(provider: () => Iterable<string>): () => void {
      stop();
      openDraftIds = provider;
      phase = "active";
      holdLock();
      listen(true);
      beat();
      return () => {
        if (openDraftIds !== provider) return;
        openDraftIds = () => [];
        stop();
        if (listeners.size) announce();
      };
    },

    /** Publishes at once: call when the open set changes, as other windows'
     * sweeps may run before the next beat. */
    republishOpenDrafts: publish,

    /**
     * Whether the quota sweep must keep this row. A hash-only row is also
     * kept while a tab of the same bytes is open under its source's id: that
     * tab may still adopt it (claimDraft), and builds before source ids
     * published only the hash.
     */
    isDraftProtected(id: string): boolean {
      if (!isHashOnlyDraftId(id)) return anyOpen((openId) => openId === id);
      return anyOpen((openId) => draftContentHash(openId) === id);
    },

    /** Whether a tab in any window holds exactly this draft id. */
    isDraftOpen(id: string): boolean {
      return anyOpen((openId) => openId === id);
    },

  };
}

function newSessionId(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid) return uuid;
  // randomUUID exists only in secure contexts (not plain http hosts).
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

/** This window's publisher under `keyPrefix`, over localStorage and Web Locks. */
export function createWindowProtection(keyPrefix?: string) {
  return createDraftProtection({
    storage: () => (typeof localStorage === "undefined" ? null : localStorage),
    now: () => Date.now(),
    setTimeout: (run, ms) => globalThis.setTimeout(run, ms) as unknown as number,
    clearTimeout: (handle) => globalThis.clearTimeout(handle),
    target: typeof window === "undefined" ? null : window,
    sessionId: newSessionId(),
    locks: (typeof navigator === "undefined" ? null : navigator.locks) ?? null,
    keyPrefix,
  });
}

const shared = createWindowProtection();

export const readDraftProtection = shared.readProtection;
export const refreshDraftProtection = shared.refreshProtection;
export const watchDraftProtection = shared.watchProtection;
export const protectOpenDrafts = shared.protectOpenDrafts;
export const isDraftProtected = shared.isDraftProtected;
export const isDraftOpen = shared.isDraftOpen;
export const republishOpenDrafts = shared.republishOpenDrafts;
