import { useCallback, useId } from "react";
import { useTranslation } from "react-i18next";
import { formatBytes } from "../../shared/format";
import type { HomeRow } from "../hooks/useHomeDocuments";
import { Ic } from "./icons";

function Preview({ format, preview }: Pick<HomeRow, "format" | "preview">) {
  if (format === "pdf" && preview?.thumb) {
    return <img src={preview.thumb} alt="" draggable={false} />;
  }
  if (format === "markdown" && preview?.textPreview) {
    return <span className="shioriHomeExcerpt">{preview.textPreview}</span>;
  }
  if (format === "html" && preview?.htmlPreview) {
    // The source is untrusted. Keep the preview inert, with no credentials,
    // scripts, or external loads, including those introduced via CSS.
    return (
      <iframe
        title=""
        tabIndex={-1}
        sandbox=""
        scrolling="no"
        srcDoc={`<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; media-src data:; style-src 'unsafe-inline' data:; font-src data:;"><base target="_blank">${preview.htmlPreview}`}
      />
    );
  }
  return <Ic.file width={26} height={26} />;
}

export type HomePosition = { kind: HomeRow["kind"]; index: number; origin: HTMLElement };

export function HomeDocumentRow({
  row,
  age,
  index,
  remember,
}: {
  row: HomeRow;
  age: string | null;
  index: number;
  remember: (position: HomePosition) => void;
}) {
  const { t } = useTranslation();
  const details = useId();
  const { kind } = row;
  // A queued close can be refused or finish after focus moved. Capture
  // the disappearing row while its controls are still in the document.
  const track = useCallback((node: HTMLLIElement | null) => {
    if (!node) return;
    return () => {
      if (node.contains(document.activeElement)) remember({ origin: node, kind, index });
    };
  }, [kind, index, remember]);
  const action = row.kind === "tab"
    ? t("tabs.closeNamed", { title: row.name })
    : t("landing.forgetRecent", { name: row.name });

  return (
    <li className="shioriHomeRow" ref={track}>
      <div className="shioriHomePreview" aria-hidden inert>
        <Preview format={row.format} preview={row.preview} />
      </div>
      <button
        type="button"
        className="shioriHomeVisit"
        data-home-tab={row.kind === "tab" ? row.key : undefined}
        data-recent-open={row.kind === "recent" ? "" : undefined}
        aria-label={row.name}
        aria-describedby={details}
        onClick={row.open}
        title={row.name}
      >
        <bdi className="shioriHomeFilename">{row.name}</bdi>
        <span id={details} className="shioriHomeInfo">
          {row.location && <bdi dir="ltr">{row.location}</bdi>}
          <span>{row.detail} · {formatBytes(row.size)}</span>
          {row.status.map((state) => <strong key={state}>{state}</strong>)}
          {row.kind === "recent" && row.needsAccess && (
            <strong title={t("landing.recentNeedsAccessHint")}>
              {t("landing.recentNeedsAccess")}
            </strong>
          )}
          {age && <span>{age}</span>}
        </span>
      </button>
      <button
        type="button"
        className="shioriHomeFileAction"
        title={action}
        aria-label={action}
        aria-describedby={details}
        onClick={(event) => {
          // WebKit does not focus a button on pointer activation.
          event.currentTarget.focus({ preventScroll: true });
          if (row.kind === "tab") return row.close();
          // A confirmation may take focus before the row disappears.
          remember({ kind, index, origin: event.currentTarget });
          row.remove();
        }}
      >
        {row.kind === "tab" ? <Ic.x aria-hidden /> : <Ic.removeFromList aria-hidden />}
      </button>
    </li>
  );
}
