import type { DraftWriteVersion } from "./drafts";

type DraftOwner = { doc: object; draftVersion?: DraftWriteVersion | null };
type Observation = { version: DraftWriteVersion | null };

// Two documents can share a storage ID without having read the same version.
// A suspended editor carries its own version in the persisted snapshot.
const saved = new WeakMap<object, Observation>();

/** Only this document's open, approved restore or successful write counts. */
export function observedDraftVersion(opened: DraftOwner | null): DraftWriteVersion | null {
  if (!opened) return null;
  const observation = saved.get(opened.doc);
  return observation ? observation.version : opened.draftVersion ?? null;
}

export function rememberDraftVersion({ doc, version }: Observation & { doc: object }): void {
  saved.set(doc, { version });
}

/**
 * A write can commit before it finishes quota housekeeping. Advance the
 * basis of the next edit, unless a decision in the meantime established
 * another one. Even a second explicit "no draft" is a new observation.
 */
export function beginDraftWrite(opened: DraftOwner) {
  const { doc } = opened;
  const previous = saved.get(doc);
  const isCurrent = () => saved.get(doc) === previous;
  return {
    expectedVersion: observedDraftVersion(opened),
    isCurrent,
    commit(version: DraftWriteVersion | null) {
      if (!isCurrent()) return false;
      rememberDraftVersion({ doc, version });
      return true;
    },
  };
}
