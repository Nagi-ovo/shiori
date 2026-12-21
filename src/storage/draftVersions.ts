import type { Store } from "../editor/store/store";
import type { DraftWriteVersion } from "./drafts";

/** Distinguish concurrent writes even on the same millisecond clock tick. */
export function createDraftRevision(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  return uuid ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

/** Valid in both crash logs and suspended sessions. Older rows lack a revision. */
export function isDraftVersion(value: unknown): value is DraftWriteVersion | null {
  if (value === null) return true;
  return typeof value === "object" &&
    "lastTouched" in value &&
    typeof value.lastTouched === "number" && Number.isFinite(value.lastTouched) &&
    "revision" in value &&
    (value.revision === null || typeof value.revision === "string");
}

type DraftOwner = { doc: object; draftVersion?: DraftWriteVersion | null };
type Inputs = Pick<Store, "model" | "undoStack" | "completedLiveOperationIds">;

export type DraftPosition =
  | { kind: "untracked" }
  | { kind: "pending" | "saved"; draftId: string };

type Observation = { version: DraftWriteVersion | null } & (
  | { kind: "untracked" }
  | { kind: "pending"; draftId: string }
  | { kind: "saved"; draftId: string; inputs: WeakSet<object> }
);

// Each open document observes its own version, even across hook remounts.
// Remember identity without pinning discarded histories after a failed save.
const observations = new WeakMap<object, Observation>();

/** Only this document's open, approved restore or successful write counts. */
export function observedDraftVersion(opened: DraftOwner | null): DraftWriteVersion | null {
  if (!opened) return null;
  const observation = observations.get(opened.doc);
  return observation ? observation.version : opened.draftVersion ?? null;
}

export function rememberDraftVersion({ doc, version }: {
  doc: object;
  version: DraftWriteVersion | null;
}): void {
  observations.set(doc, { kind: "untracked", version });
}

function saved({
  version, draftId, inputs,
}: {
  version: DraftWriteVersion | null;
  draftId: string;
  inputs: Inputs;
}): Observation {
  // The model, history array and receipt set are disjoint, immutable inputs.
  // Never add a later input to this set, even if the revision did not change.
  return {
    kind: "saved", version, draftId,
    inputs: new WeakSet<object>([inputs.model, inputs.undoStack, inputs.completedLiveOperationIds]),
  };
}

/** Bind a recovered row before its editor can receive the first edit. */
export function rememberDraftLoad({ state, position }: {
  state: Pick<Store, "opened"> & Inputs;
  position: DraftPosition;
}): void {
  const { opened } = state;
  if (!opened || position.kind === "untracked") return;
  const version = opened.draftVersion ?? null;
  const { draftId } = position;
  observations.set(opened.doc, position.kind === "saved"
    ? saved({ version, draftId, inputs: state })
    : { kind: "pending", version, draftId });
}

export function draftPosition(state: Inputs & {
  opened: DraftOwner | null;
  draftId: string | null;
}): DraftPosition["kind"] {
  const seen = state.opened && observations.get(state.opened.doc);
  if (!seen || seen.kind === "untracked") return "untracked";
  if (seen.kind === "pending" || state.draftId !== seen.draftId) return "pending";
  return seen.inputs.has(state.model) &&
    seen.inputs.has(state.undoStack) &&
    seen.inputs.has(state.completedLiveOperationIds) ? "saved" : "pending";
}

// Object identity ends at the structured clone boundary. Bind the saved or
// pending state to the specific destination and the version the tab observed.
function checkpoint({ draftId, version, kind }: {
  draftId: string;
  version: DraftWriteVersion | null;
  kind: DraftPosition["kind"];
}) {
  return JSON.stringify([kind, draftId, version && [version.lastTouched, version.revision]]);
}

export function captureDraftPosition(state: Inputs & Pick<Store, "opened">) {
  const draftVersion = observedDraftVersion(state.opened);
  const seen = state.opened && observations.get(state.opened.doc);
  if (!seen || seen.kind === "untracked") return { draftVersion };
  const { draftId } = seen;
  const { opened, model, undoStack, completedLiveOperationIds } = state;
  const kind = draftPosition({ opened, draftId, model, undoStack, completedLiveOperationIds });
  return { draftVersion, draftCheckpoint: checkpoint({ kind, draftId, version: draftVersion }) };
}

export function resumeDraftPosition({ draftId, snapshot }: {
  draftId: string;
  snapshot: { draftVersion?: DraftWriteVersion | null; draftCheckpoint?: unknown };
}): DraftPosition {
  const { draftVersion: version, draftCheckpoint: marker } = snapshot;
  if (version !== undefined && typeof marker === "string") {
    for (const kind of ["saved", "pending"] satisfies DraftPosition["kind"][]) {
      if (marker === checkpoint({ kind, draftId, version })) return { kind, draftId };
    }
  }
  // Older, incomplete or foreign records cannot suppress an outstanding save.
  return { kind: "untracked" };
}

/**
 * A write can commit before it finishes quota housekeeping. Advance the
 * basis of the next edit, unless a decision in the meantime established
 * another one. Even a second explicit "no draft" is a new observation.
 */
export function beginDraftWrite({ opened, draftId, inputs }: {
  opened: DraftOwner;
  draftId: string;
  inputs: Inputs;
}) {
  const { doc } = opened;
  const previous = observations.get(doc);
  const isCurrent = () => observations.get(doc) === previous;
  return {
    expectedVersion: observedDraftVersion(opened),
    isCurrent,
    commit(version: DraftWriteVersion | null) {
      if (!isCurrent()) return false;
      observations.set(doc, saved({ version, draftId, inputs }));
      return true;
    },
  };
}
