import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { CAPABILITIES, IS_TAURI } from "../../platform";
import {
  canUseWebFileHandles,
  forgetWebFileHandle,
} from "../../storage/recentFileHandles";
import { workspaceSourceUse } from "../../storage/workspaceSourceReservations";
import {
  canReopenRecent,
  forgetRecent,
  getRecent,
  hasLocalWork,
  recentEntryKey,
  recentStatus,
  type RecentEntry,
} from "../recentDocs";
import { toast } from "../toast";

type Item = { key: string; entry: RecentEntry; needsAccess: boolean };
type Review = { item: Item; use: ReturnType<typeof workspaceSourceUse> };
type Removal = "removed" | "changed" | "unchanged";

// Home remounts on each visit. Identify copies by their reopen source, even
// when the names match. A new version in another window gets a fresh review.
export function useRecentDocuments(
  reopen: (entry: RecentEntry) => Promise<boolean>,
) {
  const { t } = useTranslation();
  const webHandles = CAPABILITIES.webFileHandles && canUseWebFileHandles();
  function readItems(): Item[] {
    const access = { ...CAPABILITIES, webFileHandles: webHandles };
    return getRecent()
      .filter((entry) => canReopenRecent({ entry, access }))
      .map((entry) => ({ key: recentEntryKey(entry), entry, needsAccess: false }));
  }
  const [items, setItems] = useState(readItems);
  const [review, setReview] = useState<Review | null>(null);
  const opening = useRef(false);

  function markAccess(key: string, needsAccess: boolean) {
    setItems((current) =>
      current.map((item) => item.key === key ? { ...item, needsAccess } : item),
    );
  }

  function report(status: "changed" | "unavailable") {
    setReview(null);
    if (status === "changed") {
      setItems(readItems());
      toast.show(t("landing.recentChanged"));
    } else {
      toast.error(t("landing.recentUnavailable"));
    }
  }

  async function open({ key, entry, needsAccess }: Item) {
    if (opening.current) return;
    const status = recentStatus(entry);
    if (status !== "current") return report(status);
    opening.current = true;
    setReview(null);
    if (needsAccess) markAccess(key, false);
    try {
      if (await reopen(entry)) return;
      // Acquisition forgets missing sources. A revoked permission leaves
      // the record intact so the reader can grant access again.
      const latest = recentStatus(entry);
      if (latest === "changed") setItems(readItems());
      else if (latest === "current" && !IS_TAURI) markAccess(key, true);
    } finally {
      opening.current = false;
    }
  }

  function remove({ item, action }: { item: Item; action: "request" | "confirm" }): Removal {
    if (opening.current) return "unchanged";
    const { entry, key } = item;
    const use = workspaceSourceUse(entry);
    if (hasLocalWork(entry) && (action === "request" || use !== "unused")) {
      const status = recentStatus(entry);
      if (status === "current") setReview({ item, use });
      else report(status);
      return status === "changed" ? status : "unchanged";
    }

    // Check the revision again in the same operation that writes the list.
    const result = forgetRecent(entry);
    if (result !== "removed") {
      report(result);
      return result === "changed" ? result : "unchanged";
    }
    setReview(null);
    if (use === "unused") void forgetWebFileHandle(entry.webFileHandleId);
    setItems((current) => current.filter((row) => row.key !== key));
    return result;
  }

  return {
    showPickerHint: !IS_TAURI && !webHandles,
    rows: items.map((item) => ({
      ...item,
      open: () => void open(item),
      remove: () => remove({ item, action: "request" }),
    })),
    review: review && {
      key: review.item.key,
      entry: review.item.entry,
      namesake: items.some(({ key, entry }) =>
        key !== review.item.key && entry.name === review.item.entry.name,
      ),
      use: review.use,
      cancel: () => setReview(null),
      open: () => void open(review.item),
      confirm: () => remove({ item: review.item, action: "confirm" }),
    },
  };
}
