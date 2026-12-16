import type { DraftWriteVersion } from "./drafts";

// Two documents can share a storage ID without having read the same version.
// A suspended editor carries its own version in the persisted snapshot.
const saved = new WeakMap<object, DraftWriteVersion | null>();

/** Only this document's open, approved restore or successful write counts. */
export function observedDraftVersion(
  opened: { doc: object; draftVersion?: DraftWriteVersion | null } | null,
): DraftWriteVersion | null {
  if (!opened) return null;
  const version = saved.get(opened.doc);
  return version === undefined ? opened.draftVersion ?? null : version;
}

export function rememberDraftVersion({
  doc,
  version,
}: {
  doc: object;
  version: DraftWriteVersion | null;
}): void {
  saved.set(doc, version);
}
