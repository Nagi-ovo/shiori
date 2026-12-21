import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { DocumentModel } from "../../pdf/model/types";
import type { DraftPromptAction } from "../../workspace/draftDecisions";
import type { PendingRestore } from "../../workspace/types";
import { useEditorStore } from "../store/store";
import { IconBtn, Modal } from "./ui";
import "./RestoreDraftDialog.css";

type Props = {
  draft: Pick<PendingRestore,
    "phase" | "fileName" | "lastTouched" | "draftModelPages" | "draftModelOverlays" | "draftModelFormEdits"
  >;
  onDecide: (action: DraftPromptAction) => void;
};

// Keep a comparison available even when the two versions were saved
// seconds apart. Count changed fields without exposing their contents.
function VersionSummary({ draft }: Pick<Props, "draft">) {
  const { t, i18n } = useTranslation();
  const current = useEditorStore((state) => state.model);
  const savedAt = new Date(draft.lastTouched);
  const showFields = draft.draftModelFormEdits?.length || current.formEdits?.length;
  function describe({ pages, overlays, formEdits }: DocumentModel) {
    const details = [
      t("drafts.pages", { count: pages.length }),
      t("drafts.annotations", { count: overlays.length }),
    ];
    if (showFields) details.push(t("drafts.fields", { count: formEdits?.length ?? 0 }));
    return details.join(" · ");
  }
  return (
    <dl className="shioriDraftVersions">
      <div>
        <dt>{t("drafts.savedVersion")}</dt>
        <dd>{describe({
          pages: draft.draftModelPages,
          overlays: draft.draftModelOverlays,
          formEdits: draft.draftModelFormEdits,
        })}</dd>
        {Number.isFinite(savedAt.getTime()) && (
          <dd>
            <time dateTime={savedAt.toISOString()}>
              {savedAt.toLocaleString(i18n.resolvedLanguage ?? i18n.language, {
                dateStyle: "medium", timeStyle: "medium",
              })}
            </time>
          </dd>
        )}
      </div>
      <div>
        <dt>{t("drafts.currentVersion")}</dt>
        <dd>{describe(current)}</dd>
      </div>
    </dl>
  );
}

export function RestoreDraftDialog({ draft, onDecide }: Props) {
  const { t } = useTranslation();
  const [confirming, setConfirming] = useState<Props["draft"] | null>(null);
  const message = useRef<HTMLDivElement>(null);
  const { phase, fileName } = draft;
  const busy = phase === "checking";
  const confirm = phase === "ready" && confirming === draft;
  const dismiss = () => onDecide("dismiss");

  // Replacing a button under a finger or a held Enter key must never
  // authorize a different saved copy. Focus the message on each step.
  useLayoutEffect(() => {
    message.current?.focus({ preventScroll: true });
  }, [phase, confirm]);

  let title = t("drafts.restoreTitle");
  let body: string;
  let actions: ReactNode;
  switch (phase) {
    case "checking":
      body = t("drafts.checking");
      break;
    case "missing":
      title = t("drafts.missingTitle");
      body = t("drafts.missingBody");
      actions = <IconBtn tone="primary" onClick={dismiss}>{t("drafts.continue")}</IconBtn>;
      break;
    case "changed":
    case "failed":
      title = phase === "changed" ? t("drafts.changedTitle") : t("drafts.failedTitle");
      body = phase === "changed" ? t("drafts.changedBody") : t("drafts.failedBody");
      actions = (
        <>
          <IconBtn tone="outline" onClick={dismiss}>{t("drafts.later")}</IconBtn>
          <IconBtn tone="primary" onClick={() => onDecide("review")}>{t("drafts.review")}</IconBtn>
        </>
      );
      break;
    case "ready":
      if (confirm) title = t("drafts.discardConfirmTitle");
      body = confirm ? t("drafts.discardConfirmBody") : t("drafts.restoreBody");
      actions = confirm ? (
        <>
          <IconBtn tone="outline" onClick={() => setConfirming(null)}>{t("drafts.discardCancel")}</IconBtn>
          <IconBtn tone="primary" onClick={() => onDecide("discard")}>{t("drafts.discardConfirm")}</IconBtn>
        </>
      ) : (
        <>
          <IconBtn tone="outline" onClick={() => setConfirming(draft)}>{t("drafts.discard")}</IconBtn>
          <IconBtn tone="primary" onClick={() => onDecide("restore")}>{t("drafts.restore")}</IconBtn>
        </>
      );
      break;
  }
  return (
    <Modal
      onClose={dismiss}
      closeDisabled={busy}
      title={title}
      subtitle={fileName}
      footer={actions && (
        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", flexWrap: "wrap" }}>
          {actions}
        </div>
      )}
    >
      <div
        ref={message}
        role={busy ? "status" : phase === "ready" ? undefined : "alert"}
        tabIndex={-1}
        className="shioriDraftExplanation"
      >
        {body}
      </div>
      {phase === "ready" && !confirm && <VersionSummary draft={draft} />}
    </Modal>
  );
}
