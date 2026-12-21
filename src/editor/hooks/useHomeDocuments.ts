import { useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import {
  isTextDocumentKind,
  sourceKey,
  type DocumentKind,
  type DocumentSource,
} from "../../documents/types";
import { CAPABILITIES, IS_TAURI } from "../../platform";
import { canUseWebFileHandles, forgetWebFileHandle } from "../../storage/recentFileHandles";
import { workspaceSourceUse } from "../../storage/workspaceSourceReservations";
import { textReopenCacheId } from "../../workspace/tabSources";
import type { WorkspaceRuntimeTab } from "../../workspace/types";
import type { WorkspaceStore } from "../../workspace/workspaceStore";
import {
  canReopenRecent,
  createRecentFeed,
  forgetRecent,
  hasLocalWork,
  recentByteSource,
  recentStatus,
  type RecentEntry,
  type RecentVisit,
} from "../recentDocs";
import { toast } from "../toast";

type SavedFile = RecentVisit & { key: string };
type Review = { item: SavedFile; use: ReturnType<typeof workspaceSourceUse> };

type Ports = {
  workspace: WorkspaceStore;
  tabFlows: {
    activate: (id: string) => Promise<void>;
    close: (id: string) => Promise<void>;
  };
  reopen: (entry: RecentEntry) => Promise<boolean>;
  needsExport: (tab: WorkspaceRuntimeTab) => boolean;
};

export type HomeRow = {
  key: string;
  name: string;
  format: DocumentKind;
  size: number;
  preview: Pick<RecentEntry, "thumb" | "textPreview" | "htmlPreview"> | undefined;
  detail: string;
  location: string | null;
  status: string[];
  open: () => void;
} & (
  | { kind: "tab"; close: () => void }
  | { kind: "recent"; savedAt: number; needsAccess: boolean; remove: () => void }
);

function edition(format: DocumentKind, source: DocumentSource) {
  const key = sourceKey(source);
  return key && format + "/" + key;
}

// A selected text edit reopens by cache ID. The original path or handle
// can still reach its open tab. A different cached edit must remain visible.
function partition({ tabs, visits, webFileHandles }: {
  tabs: WorkspaceRuntimeTab[];
  visits: RecentVisit[] | null;
  webFileHandles: boolean;
}) {
  const access = { ...CAPABILITIES, webFileHandles };
  const history = new Map<string, SavedFile>();
  for (const visit of visits ?? []) {
    const { entry } = visit;
    const key = edition(entry.kind ?? "pdf", recentByteSource(entry));
    if (key && canReopenRecent({ entry, access })) history.set(key, { ...visit, key });
  }
  const open = tabs.map((tab) => {
    const original = edition(tab.kind, tab.source);
    const copy = isTextDocumentKind(tab.kind) ? textReopenCacheId(tab) : undefined;
    const address = copy ? edition(tab.kind, { type: "cache", id: copy }) : original;
    const match = address ? history.get(address)?.entry : undefined;
    if (address) history.delete(address);
    if (original && tab.source.type !== "cache") history.delete(original);
    return { tab, match };
  });
  return { open, closed: Array.from(history.values()) };
}

// Show just enough parent folders to distinguish repeated file names.
// Browser handles have no path, so the stable tab position is more useful.
function parents(path?: string) {
  return path?.split(/[\\/]/u).filter(Boolean).slice(0, -1) ?? [];
}

function folderLabels(files: { name: string; path?: string }[]) {
  const folders = new Map<string, string[][]>();
  for (const { name, path } of files) {
    const parts = parents(path);
    const group = folders.get(name);
    if (group) group.push(parts);
    else folders.set(name, [parts]);
  }
  return ({ name, path, fallback }: { name: string; path?: string; fallback: string | null }) => {
    const group = folders.get(name);
    if (!group || group.length === 1) return null;
    const parts = parents(path);
    for (let size = 1; size <= parts.length; size++) {
      const suffix = parts.slice(-size).join("/");
      if (group.filter((other) => other.slice(-size).join("/") === suffix).length === 1) {
        return suffix;
      }
    }
    return fallback;
  };
}

export function useHomeDocuments({ workspace: useWorkspace, tabFlows, reopen, needsExport }: Ports) {
  const { t } = useTranslation();
  const tabs = useWorkspace((state) => state.tabs);
  const [feed] = useState(createRecentFeed);
  const visits = useSyncExternalStore(feed.subscribe, feed.getSnapshot);
  const [review, setReview] = useState<Review | null>(null);
  const opening = useRef(false);
  const webFileHandles = CAPABILITIES.webFileHandles && canUseWebFileHandles();
  const { open, closed } = useMemo(
    () => partition({ tabs, visits, webFileHandles }),
    [tabs, visits, webFileHandles],
  );
  const location = folderLabels([
    ...open.map(({ tab }) => ({
      name: tab.title, path: tab.source.type === "path" ? tab.source.path : undefined,
    })),
    ...closed.map(({ entry }) => entry),
  ]);

  function report(status: "changed" | "unavailable") {
    setReview(null);
    if (status === "changed") {
      feed.reload();
      toast.show(t("landing.recentChanged"));
    } else {
      toast.error(t("landing.recentUnavailable"));
    }
  }

  async function openRecent({ entry, needsAccess }: SavedFile) {
    if (opening.current) return;
    const status = recentStatus(entry);
    if (status !== "current") return report(status);
    opening.current = true;
    setReview(null);
    if (needsAccess) feed.markAccess({ entry, needsAccess: false });
    try {
      if (await reopen(entry)) return;
      const latest = recentStatus(entry);
      if (latest === "changed") feed.reload();
      else if (latest === "current" && !IS_TAURI) feed.markAccess({ entry, needsAccess: true });
    } finally {
      opening.current = false;
    }
  }

  function remove({ item, action }: { item: SavedFile; action: "request" | "confirm" }) {
    if (opening.current) return;
    const { entry } = item;
    const use = workspaceSourceUse(entry);
    if (hasLocalWork(entry) && (action === "request" || use !== "unused")) {
      const status = recentStatus(entry);
      if (status === "current") setReview({ item, use });
      else report(status);
      return;
    }

    // Check the original revision again in the operation that writes the list.
    const result = forgetRecent(entry);
    if (result !== "removed") return report(result);
    setReview(null);
    if (use === "unused") void forgetWebFileHandle(entry.webFileHandleId);
  }

  function detail({ format, page, pages }: { format: DocumentKind; page?: number; pages?: number }) {
    switch (format) {
      case "docx": return t("landing.formatWord");
      case "markdown": return t("landing.formatMarkdown");
      case "html": return t("landing.formatHtml");
      case "pdf":
        if (page !== undefined) return t("find.page", { page: page + 1 });
        return pages ? t("landing.recentPages", { count: pages }) : t("landing.formatPdf");
    }
  }
  function edits(linked: boolean) {
    return linked ? t("documents.unsavedEdits") : t("documents.unsavedCopy");
  }

  return {
    tabs: open.map(({ tab, match }, index): HomeRow => {
      const path = tab.source.type === "path" ? tab.source.path : undefined;
      const status: string[] = [];
      if (tab.status === "unavailable") status.push(t("documentTree.unavailable"));
      if (tab.status === "loading") status.push(t("documents.loading"));
      if (match?.localPdf === "merged") status.push(t("landing.mergedPdf"));
      if (tab.textDirty) status.push(edits(Boolean(path) || tab.source.type === "webFileHandle"));
      if (tab.kind === "pdf" && needsExport(tab)) status.push(t("exportStatus.needsExport"));
      return {
        kind: "tab",
        key: tab.id,
        name: tab.title,
        format: tab.kind,
        size: tab.size,
        preview: match,
        detail: detail({ format: tab.kind, page: tab.pdfView?.pageIndex, pages: match?.pages }),
        location: location({ name: tab.title, path, fallback: t("landing.tabNumber", { number: index + 1 }) }),
        status,
        open: () => void tabFlows.activate(tab.id),
        close: () => void tabFlows.close(tab.id),
      };
    }),
    recent: closed.map((item): HomeRow => {
      const { entry, needsAccess, key } = item;
      const format = entry.kind ?? "pdf";
      const status: string[] = [];
      if (entry.textDirty) status.push(edits(Boolean(entry.path || entry.webFileHandleId)));
      if (entry.localPdf === "merged") status.push(t("landing.mergedPdf"));
      return {
        kind: "recent",
        key,
        name: entry.name,
        format,
        size: entry.size,
        preview: entry,
        savedAt: entry.savedAt,
        detail: detail({ format, pages: entry.pages }),
        location: location({ name: entry.name, path: entry.path, fallback: null }),
        needsAccess,
        status,
        open: () => void openRecent(item),
        remove: () => remove({ item, action: "request" }),
      };
    }),
    retry: visits === null ? feed.reload : null,
    showPickerHint: !IS_TAURI && !webFileHandles,
    review: review && {
      key: review.item.key,
      entry: review.item.entry,
      namesake: closed.some(({ key, entry }) =>
        key !== review.item.key && entry.name === review.item.entry.name,
      ) || tabs.some((tab) => tab.title === review.item.entry.name),
      use: review.use,
      cancel: () => setReview(null),
      open: () => void openRecent(review.item),
      confirm: () => remove({ item: review.item, action: "confirm" }),
    },
  };
}

export type HomeDocuments = ReturnType<typeof useHomeDocuments>;
