import { useCallback, useEffect, useId, useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { formatBytes, formatRelative, relativeLabelsFor } from "../../shared/format";
import type { HomeDocuments, HomeRow } from "../hooks/useHomeDocuments";
import { useNow } from "../hooks/useNow";
import { HomeDocumentRow, type HomePosition } from "./HomeDocumentRow";
import { Modal } from "./ui";
import "./RecentDocuments.css";

export function HomeDocumentList({
  documents: { tabs, recent, retry, review, showPickerHint },
  focusOpenFile,
}: {
  documents: HomeDocuments;
  focusOpenFile: () => void;
}) {
  const { t, i18n } = useTranslation();
  const now = useNow(60_000);
  const labels = relativeLabelsFor(i18n.resolvedLanguage ?? i18n.language);
  const list = useRef<HTMLDivElement>(null);
  const fallback = useRef<HomePosition | null>(null);

  const remember = useCallback((position: HomePosition) => {
    fallback.current = position;
  }, []);

  // Modal cleanup restores the original trigger if it survived. When a
  // row actually went away, select its neighbour's primary action.
  useEffect(() => {
    const lost = fallback.current;
    if (!lost || review) return;
    fallback.current = null;
    if (lost.origin.isConnected) return;
    if (document.activeElement && document.activeElement !== document.body) return;
    const selector = lost.kind === "tab" ? "[data-home-tab]" : "[data-recent-open]";
    const group = list.current?.querySelectorAll<HTMLButtonElement>(selector);
    const next = group?.[Math.min(lost.index, group.length - 1)]
      ?? list.current?.querySelector<HTMLButtonElement>("[data-home-tab],[data-recent-open]");
    if (next) next.focus();
    else focusOpenFile();
  });

  function rows(files: HomeRow[]) {
    return (
      <ul className="shioriHomeFiles">
        {files.map((row, index) => (
          <HomeDocumentRow
            key={row.key}
            row={row}
            index={index}
            age={row.kind === "recent" ? formatRelative(row.savedAt, now, labels) : null}
            remember={remember}
          />
        ))}
      </ul>
    );
  }

  return (
    <>
      <div className="shioriHomeDocuments" data-landing-recent-list ref={list}>
        {tabs.length > 0 && (
          <section aria-labelledby="landing-open-heading">
            <h2 id="landing-open-heading">{t("landing.openTabs")} <span>{tabs.length}</span></h2>
            {rows(tabs)}
          </section>
        )}
        {(recent.length > 0 || retry || tabs.length === 0) && (
          <section aria-labelledby="landing-recent-heading">
            <h2 id="landing-recent-heading">{t("landing.recentHeader")}</h2>
            {retry ? (
              <div className="shioriHomeHistoryError">
                <span role="status">{t("landing.historyReadFailed")}</span>
                <button type="button" onClick={(event) => {
                  remember({ kind: "recent", index: 0, origin: event.currentTarget });
                  retry();
                }}>
                  {t("landing.retryHistory")}
                </button>
              </div>
            ) : recent.length > 0 ? rows(recent) : (
              <p className="shioriHomeEmpty">
                {t(showPickerHint ? "landing.recentUnsupported" : "landing.recentEmpty")}
              </p>
            )}
          </section>
        )}
      </div>
      {review && <RemoveDialog review={review} onConfirm={review.confirm} />}
    </>
  );
}

function RemoveDialog({
  review: { entry, namesake, use, open, cancel },
  onConfirm,
}: {
  review: NonNullable<HomeDocuments["review"]>;
  onConfirm: () => void;
}) {
  const { t, i18n } = useTranslation();
  const label = useId();
  const cancelButton = useRef<HTMLButtonElement>(null);
  const filename = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const cancel = cancelButton.current;
    const panel = cancel?.closest('[role="dialog"]');
    if (!cancel || !panel) return;
    // Focusing a button below the fold would scroll past the warning.
    const fits = cancel.getBoundingClientRect().bottom <= panel.getBoundingClientRect().bottom;
    (fits ? cancel : filename.current)?.focus({ preventScroll: true });
    function revealAction() {
      const focused = document.activeElement;
      if (focused instanceof HTMLButtonElement && panel?.contains(focused)) {
        focused.scrollIntoView({ block: "nearest" });
      }
    }
    window.addEventListener("resize", revealAction);
    return () => window.removeEventListener("resize", revealAction);
  }, [use]);
  const closed = use === "unused";
  const merged = entry.localPdf === "merged";
  const title = !closed
    ? t("landing.remove.inUse")
    : merged ? t("landing.remove.mergedTitle") : t("landing.remove.title");
  const date = new Date(entry.savedAt);
  const lastVisit = namesake && entry.savedAt > 0 && Number.isFinite(date.valueOf())
    ? date.toLocaleString(i18n.resolvedLanguage, { dateStyle: "medium", timeStyle: "medium" })
    : null;
  const explanation = use === "here"
    ? t("landing.remove.here")
    : use === "elsewhere"
      ? t("landing.remove.elsewhere")
      : merged
        ? t("landing.remove.merged")
        : t("landing.remove.text");
  return (
    <Modal
      title={title}
      width={542}
      onClose={cancel}
      hideClose
    >
      <div id={label} className="shioriRecentReview">
        <bdi ref={filename} tabIndex={-1}>{entry.name}</bdi>
        {entry.path && entry.path !== entry.name ? <bdi dir="ltr">{entry.path}</bdi> : null}
        {namesake ? (
          <small>{lastVisit && `${lastVisit} · `}{formatBytes(entry.size)}</small>
        ) : null}
        <p>
          {explanation}
          {closed && (entry.path || entry.webFileHandleId)
            ? " " + t("landing.remove.original")
            : null}
        </p>
      </div>
      <div className="shioriRecentActions">
        <button ref={cancelButton} type="button" aria-describedby={label} onClick={cancel}>
          {t("landing.remove.cancel")}
        </button>
        {use !== "elsewhere" ? (
          <button type="button" className="open" onClick={open}>
            {use === "here" ? t("landing.remove.back") : t("landing.remove.open")}
          </button>
        ) : null}
        {closed ? (
          <button type="button" className="discard" onClick={onConfirm}>
            {t("landing.remove.confirm")}
          </button>
        ) : null}
      </div>
    </Modal>
  );
}
