import { useState } from "react";
import { CAPABILITIES, IS_TAURI } from "../../platform";
import {
  canUseWebFileHandles,
  forgetWebFileHandle,
} from "../../storage/recentFileHandles";
import {
  canReopenRecent,
  forgetRecent,
  getRecent,
  hasRecentEntry,
  recentEntryKey,
  type RecentEntry,
} from "../recentDocs";

// Home remounts on each visit. Keep access failures local to this visit and
// identify copies by their reopen source, even when their names are identical.
export function useRecentDocuments(
  reopen: (entry: RecentEntry) => Promise<boolean>,
) {
  const webHandles = CAPABILITIES.webFileHandles && canUseWebFileHandles();
  const [items, setItems] = useState(() => {
    const access = { ...CAPABILITIES, webFileHandles: webHandles };
    return getRecent()
      .filter((entry) => canReopenRecent({ entry, access }))
      .map((entry) => ({ key: recentEntryKey(entry), entry, needsAccess: false }));
  });

  function dismiss(key: string) {
    setItems((current) => current.filter((item) => item.key !== key));
  }

  function markAccess(key: string, needsAccess: boolean) {
    setItems((current) =>
      current.map((item) => item.key === key ? { ...item, needsAccess } : item),
    );
  }

  async function open({ key, entry, needsAccess }: (typeof items)[number]) {
    if (needsAccess) markAccess(key, false);
    if (await reopen(entry)) return;
    // Acquisition forgets missing sources. A revoked permission leaves the
    // record intact so the reader can grant access again or remove it.
    if (!hasRecentEntry(entry)) dismiss(key);
    else if (!IS_TAURI) markAccess(key, true);
  }

  return {
    showPickerHint: !IS_TAURI && !webHandles,
    rows: items.map((item) => ({
      ...item,
      open: () => void open(item),
      remove: () => {
        forgetRecent(item.entry);
        void forgetWebFileHandle(item.entry.webFileHandleId);
        dismiss(item.key);
      },
    })),
  };
}
