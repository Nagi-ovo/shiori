import { useState } from "react";
import { Landing } from "../editor/components/Landing";
import { useHomeDocuments } from "../editor/hooks/useHomeDocuments";
import type { RecentEntry } from "../editor/recentDocs";
import type { WorkspaceRuntimeTab } from "../workspace/types";
import { createWorkspaceStore, type WorkspaceStore } from "../workspace/workspaceStore";

type Props = {
  onOpen?: (files?: File[]) => void;
  onOpenChangelog?: () => void;
  onReopen?: (entry: RecentEntry) => Promise<boolean>;
  workspace?: WorkspaceStore;
  onActivate?: (id: string) => Promise<void>;
  onClose?: (id: string) => Promise<void>;
  needsExport?: (tab: WorkspaceRuntimeTab) => boolean;
};

export function TestLanding({
  onOpen = () => undefined,
  onOpenChangelog = () => undefined,
  onReopen = async () => true,
  workspace,
  onActivate = async () => undefined,
  onClose = async () => undefined,
  needsExport = () => false,
}: Props) {
  const [store] = useState(() => workspace ?? createWorkspaceStore({
    tabs: [], activeTabId: null, folderPaths: [],
  }));
  const documents = useHomeDocuments({
    workspace: store,
    tabFlows: { activate: onActivate, close: onClose },
    needsExport,
    reopen: onReopen,
  });
  return <Landing onOpen={onOpen} documents={documents} onOpenChangelog={onOpenChangelog} />;
}
