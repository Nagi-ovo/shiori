import { useCallback, useEffect, useId, useLayoutEffect, useReducer, useRef, useState } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { readStorageEstimate, type StorageEstimateResult } from "../../platform";
import { formatBytes, formatRelative, relativeLabelsFor } from "../../shared/format";
import {
  watchReviewedDrafts,
  type DraftCleanupResult,
  type DraftListing,
  type ListedDraft,
} from "../../storage/draftCleanup";
import { draftSource } from "../../storage/draftIdentity";
import drafts, { CAP_BYTES } from "../../storage/drafts";
import { useNow } from "../hooks/useNow";
import { toast } from "../toast";
import {
  DraftDeleteDialog, DraftName, DraftOutcome,
  type DraftChoice,
} from "./DraftDeleteDialog";
import { Ic } from "./icons";
import "./SettingsStorage.css";

function StorageUsage({ entries }: { entries: ListedDraft[] }) {
  const { t } = useTranslation();
  const [estimate, setEstimate] = useState<StorageEstimateResult>({
    usage: null, quota: null, persisted: null,
  });
  const [notices, setNotices] = useState(drafts.getEvictionNotices);
  useEffect(() => {
    let current = true;
    void readStorageEstimate().then(result => {
      if (!current) return;
      setEstimate(result);
      setNotices(drafts.getEvictionNotices());
    });
    return () => { current = false; };
  }, [entries]);

  function dismiss() {
    drafts.clearEvictionNotices();
    setNotices([]);
  }

  const used = estimate.usage ?? entries.reduce((sum, entry) => sum + entry.draft.storageBytes, 0);
  const limit = estimate.quota ?? CAP_BYTES;
  const fraction = limit > 0 ? Math.min(1, used / limit) : 0;
  return (
    <>
      <div className="draftUsage">
        <span>{entries.length ? t("storage.draftCount", { count: entries.length }) : t("storage.empty")}</span>
        <span>
          {estimate.quota !== null
            ? t("storage.usedOfQuota", { used: formatBytes(used), quota: formatBytes(limit) })
            : t("storage.used", { used: formatBytes(used), cap: formatBytes(limit) })}
        </span>
      </div>
      <div className="draftMeter" aria-hidden="true">
        <div style={{ width: fraction * 100 + "%" }} className={fraction > 0.85 ? "draftWarning" : undefined} />
      </div>
      {estimate.quota === null && <p>{t("storage.capNote")}</p>}
      {estimate.persisted !== null && (
        <p>{estimate.persisted ? t("storage.persistent") : t("storage.bestEffort")}</p>
      )}
      {notices.length > 0 && (
        <div className="draftWarning">
          <p>{t("storage.evictionNotice", {
            count: notices.length,
            names: notices.map(n => n.fileName).join(", "),
          })}</p>
          <button type="button" onClick={dismiss}>{t("storage.evictionDismiss")}</button>
        </div>
      )}
    </>
  );
}

// Browser handles have no path. Number repeated names before filtering
// so the label survives a partial selection and any subsequent retries.
function identifyDrafts({ entries, t }: { entries: ListedDraft[]; t: TFunction }): DraftChoice[] {
  const counts = new Map<string, number>();
  const copies = new Map<string, number>();
  for (const { draft: { fileName } } of entries) {
    counts.set(fileName, (counts.get(fileName) ?? 0) + 1);
  }
  return entries.map(entry => {
    const { id, fileName } = entry.draft;
    const source = draftSource(id);
    if (source?.type === "path") return { ...entry, detail: source.path };
    if (counts.get(fileName) === 1) return { ...entry, detail: null };
    if (source?.type !== "webFileHandle") return { ...entry, detail: t("storage.localCopy") };
    const number = (copies.get(fileName) ?? 0) + 1;
    copies.set(fileName, number);
    return { ...entry, detail: t("storage.browserCopy", { number }) };
  });
}

function DraftList({ entries, reason, onReview }: {
  entries: ListedDraft[];
  reason: string;
  onReview: (choices: DraftChoice[]) => void;
}) {
  const { t, i18n } = useTranslation();
  const now = useNow(30_000);
  const labels = relativeLabelsFor(i18n.resolvedLanguage ?? i18n.language);
  if (!entries.length) return null;
  const choices = identifyDrafts({ entries, t });
  const closed = choices.filter(item => item.kind === "closed");
  const blocked = choices.some(item => item.kind === "unknown");
  return (
    <>
      {!blocked && closed.length < entries.length && <p id={reason}>{t("storage.closeFirst")}</p>}
      <ul className="draftList">
        {choices.map(choice => {
          const { draft, detail, kind } = choice;
          const { id, fileName, fileSize, lastTouched, storageBytes } = draft;
          const title = detail && draftSource(id)?.type !== "path"
            ? t("storage.deleteCopy", { name: fileName, copy: detail })
            : t("storage.deleteNamed", { name: detail ?? fileName });
          const disabled = kind !== "closed";
          return (
            <li key={id}>
              <div>
                <DraftName choice={choice} />
                <div className="draftDetails">
                  {kind === "open" && <strong>{t("storage.open")}</strong>}
                  <span>{formatBytes(fileSize)}</span>
                  <span>{t("storage.lastEdited", { rel: formatRelative(lastTouched, now, labels) })}</span>
                  <span>{t("storage.uses", { size: formatBytes(storageBytes) })}</span>
                </div>
              </div>
              <button
                type="button"
                title={title}
                aria-label={title}
                aria-disabled={disabled}
                aria-describedby={disabled ? reason : undefined}
                onClick={() => { if (!disabled) onReview([choice]); }}
              >
                <Ic.trash />
              </button>
            </li>
          );
        })}
      </ul>
      <button
        type="button"
        className="draftBulk"
        aria-disabled={!closed.length}
        aria-describedby={closed.length ? undefined : reason}
        onClick={() => { if (closed.length) onReview(closed); }}
      >
        {t("storage.deleteClosed")}
      </button>
    </>
  );
}

export function StorageControls() {
  const { t } = useTranslation();
  const [listing, setListing] = useState<DraftListing | { kind: "loading" }>({ kind: "loading" });
  const [review, setReview] = useState<DraftChoice[] | null>(null);
  const [notice, setNotice] = useState<DraftCleanupResult | null>(null);
  const [generation, refresh] = useReducer(n => n + 1, 0);
  const feedback = useRef<HTMLDivElement>(null);
  const group = useRef<HTMLDivElement>(null);
  const reason = useId();
  const checkFailed = listing.kind === "failed" ||
    (listing.kind === "ready" && listing.entries.some(entry => entry.kind === "unknown"));

  // A successful refresh removes its own button. Only restore focus if
  // the reader was still on it when React began removing the control.
  const keepFocus = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return;
    return () => {
      if (document.activeElement === button) group.current?.focus({ preventScroll: true });
    };
  }, []);

  // A close notice would cover the controls and might promise recovery
  // after the reader has removed the draft.
  useLayoutEffect(() => toast.dismissByKind({ kind: "closedDraft" }), []);
  useEffect(() => watchReviewedDrafts(setListing), [generation]);

  // After closing the dialog, the original button may no longer exist.
  useEffect(() => {
    if (notice) feedback.current?.focus();
  }, [notice]);

  function finish(result: DraftCleanupResult | null) {
    setReview(null);
    if (!result) return;
    setNotice(result);
  }

  return (
    <div className="draftStorage" ref={group} tabIndex={-1} role="group" aria-label={t("storage.section")}>
      <div tabIndex={-1} role="status" ref={feedback}>
        {notice && <DraftOutcome result={notice} />}
      </div>
      {listing.kind === "loading" && <p role="status">{t("storage.loading")}</p>}
      {listing.kind === "ready" && <StorageUsage entries={listing.entries} />}
      {checkFailed && (
        <div className="draftWarning">
          <p id={reason} role="alert">
            {listing.kind === "failed" ? t("storage.loadFailed") : t("storage.unchecked")}
          </p>
          <button type="button" ref={keepFocus} onClick={refresh}>
            {listing.kind === "failed" ? t("storage.retry") : t("storage.checkAgain")}
          </button>
        </div>
      )}
      {listing.kind === "ready" && (
        <DraftList entries={listing.entries} reason={reason} onReview={setReview} />
      )}
      {review && <DraftDeleteDialog choices={review} onClose={finish} />}
    </div>
  );
}
