import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import {
  deleteReviewedDrafts,
  type DraftCleanupResult,
  type ListedDraft,
} from "../../storage/draftCleanup";
import { Modal } from "./Modal";

export type DraftChoice = ListedDraft & {
  /** A path or the label shown for two otherwise indistinguishable copies. */
  detail: string | null;
};

export function DraftName({ choice }: { choice: DraftChoice }) {
  const { draft, detail } = choice;
  return (
    <>
      <bdi className="draftName" title={draft.fileName}>{draft.fileName}</bdi>
      {detail && <bdi className="draftSource" title={detail}>{detail}</bdi>}
    </>
  );
}

export function DraftOutcome({ result }: { result: DraftCleanupResult }) {
  const { t } = useTranslation();
  return (
    <>
      {result.deleted > 0 && <p>{t("storage.deleted", { count: result.deleted })}</p>}
      {result.kept.length > 0 && <p>{t("storage.kept", { count: result.kept.length })}</p>}
      {result.failed.length > 0 && (
        <p className="draftWarning">{t("storage.stillSaved", { count: result.failed.length })}</p>
      )}
      {result.recovery.map(item => (
        <p key={item.id} className="draftWarning">
          {t("storage.recovery", { name: "\u2068" + item.fileName + "\u2069" })}
        </p>
      ))}
    </>
  );
}

type Review =
  | { kind: "confirm" }
  | { kind: "failed"; previous: DraftCleanupResult };

/** Keep the original reviewed versions and labels across partial retries.
 * An updated list in the drawer cannot substitute a different file. */
export function DraftDeleteDialog({ choices, onClose }: {
  choices: readonly DraftChoice[];
  onClose: (notice: DraftCleanupResult | null) => void;
}) {
  const { t, i18n } = useTranslation();
  const [review, setReview] = useState<Review>({ kind: "confirm" });
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const cancel = useRef<HTMLButtonElement>(null);
  const failure = useRef<HTMLDivElement>(null);
  const previous = review.kind === "failed" ? review.previous : null;
  const pending = previous
    ? choices.filter(choice => previous.failed.includes(choice.draft))
    : choices;
  const count = pending.length;

  useLayoutEffect(() => {
    if (review.kind === "failed") failure.current?.focus();
    else cancel.current?.focus({ preventScroll: true });
  }, [review]);

  const dismiss = () => {
    if (!inFlight.current) onClose(previous);
  };

  const remove = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    const next = await deleteReviewedDrafts({ items: pending.map(entry => entry.draft) });
    const result = previous ? {
      deleted: previous.deleted + next.deleted,
      kept: [...previous.kept, ...next.kept],
      recovery: [...previous.recovery, ...next.recovery],
      failed: next.failed,
    } : next;
    if (!result.failed.length) {
      onClose(result);
      return;
    }
    inFlight.current = false;
    setBusy(false);
    setReview({ kind: "failed", previous: result });
  };

  const when = new Intl.DateTimeFormat(i18n.resolvedLanguage ?? i18n.language, {
    dateStyle: "medium",
    timeStyle: "medium",
  });

  // Keep this modal at the top of the Escape stack during a write. A
  // disabled close handler on Modal would give Escape to Settings below.
  return createPortal(
    <Modal
      title={previous ? t("storage.failed", { count }) : t("storage.title", { count })}
      hideClose
      width={512}
      onClose={dismiss}
      footer={(
        <div className="draftActions" aria-busy={busy}>
          <button type="button" aria-disabled={busy} onClick={remove} className="draftDelete">
            {busy ? t("storage.deleting") : previous
              ? t("storage.retryFailed")
              : t("storage.confirm", { count })}
          </button>
          <button type="button" ref={cancel} aria-disabled={busy} onClick={dismiss}>
            {previous ? t("common.close") : t("storage.cancel")}
          </button>
        </div>
      )}
    >
      <div className="draftReview">
        {previous ? (
          <div ref={failure} role="alert" tabIndex={-1}>
            <DraftOutcome result={previous} />
          </div>
        ) : (
          <p>{t("storage.consequence", { count })}</p>
        )}
        <ul>
          {pending.map(choice => (
            <li key={choice.draft.id}>
              <DraftName choice={choice} />
              <span className="draftDetails">
                {t("storage.editedAt", { date: when.format(choice.draft.lastTouched) })}
              </span>
            </li>
          ))}
        </ul>
        <span className="draftProgress" role="status">{busy && t("storage.deleting")}</span>
      </div>
    </Modal>,
    document.body,
  );
}
