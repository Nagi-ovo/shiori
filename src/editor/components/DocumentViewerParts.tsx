import { useId, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { T } from "../../design/tokens";
import { Ic } from "./icons";
import { IconBtn } from "./ui";
import type { MarkdownViewMode } from "./DocumentViewer";
import "./DocumentControls.css";

export function MarkdownEditorLoading({ label }: { label: string }) {
  return (
    <div
      role="status"
      aria-label={label}
      style={{
        flex: 1,
        minHeight: 0,
        display: "flex",
        justifyContent: "center",
        padding: "clamp(28px, 5vw, 72px) 16px",
        background: T.paper,
      }}
    >
      <div
        aria-hidden="true"
        style={{
          width: "min(100%, 720px)",
          display: "flex",
          flexDirection: "column",
          gap: 12,
          opacity: 0.5,
        }}
      >
        {["42%", "78%", "64%"].map((width) => (
          <span
            key={width}
            style={{
              display: "block",
              width,
              height: 10,
              borderRadius: 3,
              background: T.rule,
            }}
          />
        ))}
      </div>
    </div>
  );
}

export function MarkdownModeToggle({
  mode,
  onChange,
}: {
  mode: MarkdownViewMode;
  onChange: (mode: MarkdownViewMode) => void;
}) {
  const { t } = useTranslation();
  const editing = mode === "edit";
  return (
    <IconBtn
      title={t(
        editing ? "documents.previewMarkdown" : "documents.editMarkdown",
      )}
      active={editing}
      onClick={() => onChange(editing ? "preview" : "edit")}
    >
      {editing ? <Ic.edit aria-hidden /> : <Ic.bookOpen aria-hidden />}
    </IconBtn>
  );
}

export type RemoteImageChoice = "block" | "load";

function ImageNotice({ choose }: { choose: (choice: RemoteImageChoice) => void }) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const descriptionId = useId();

  return (
    <div
      className="shioriImagePrompt"
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) {
          setExpanded(false);
        }
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !expanded || !trigger.current?.offsetHeight) return;
        event.preventDefault();
        event.stopPropagation();
        trigger.current.focus({ preventScroll: true });
        setExpanded(false);
      }}
    >
      <button
        className="shioriImageToggle"
        type="button"
        ref={trigger}
        aria-expanded={expanded}
        aria-controls={panelId}
        onClick={() => setExpanded(!expanded)}
      >
        {t("documents.imagesBlocked")}
        <Ic.chevDown aria-hidden />
      </button>
      <div
        id={panelId}
        className="shioriImageNotice"
        onFocus={() => setExpanded(true)}
      >
        <p id={descriptionId}>{t("documents.remoteImagesBlocked")}</p>
        <div className="shioriImageChoices">
          <button type="button" aria-describedby={descriptionId} onClick={() => choose("block")}>
            {t("documents.dismissRemoteImages")}
          </button>
          <button type="button" aria-describedby={descriptionId} onClick={() => choose("load")}>
            {t("documents.loadRemoteImages")}
          </button>
        </div>
      </div>
    </div>
  );
}

export function DocumentControlBar({
  leading,
  trailing,
  onImageChoice,
}: {
  leading?: ReactNode;
  trailing?: ReactNode;
  onImageChoice?: (choice: RemoteImageChoice) => void;
}) {
  const { t } = useTranslation();
  const controls = useRef<HTMLDivElement>(null);
  if (!leading && !trailing && !onImageChoice) return null;

  function choose(choice: RemoteImageChoice) {
    // Both choices disappear. Keep focus here so a repeated Enter cannot
    // activate the next action, which can be Run in an HTML document.
    controls.current?.focus({ preventScroll: true });
    onImageChoice?.(choice);
  }

  return (
    <div
      className="shioriDocumentControls"
      role="group"
      aria-label={t("documents.controls")}
      tabIndex={-1}
      ref={controls}
      data-image-choice={onImageChoice ? "" : undefined}
    >
      {onImageChoice ? (
        <ImageNotice choose={choose} />
      ) : leading ? (
        <div className="shioriDocumentStatus">{leading}</div>
      ) : null}
      {trailing ? <div className="shioriDocumentActions">{trailing}</div> : null}
    </div>
  );
}

export function RenderError({ message }: { message: string }) {
  return (
    <div
      role="alert"
      style={{
        border: `1px solid ${T.rule}`,
        background: T.cream,
        color: T.rect,
        padding: 16,
        borderRadius: 6,
        font: `500 13px/1.5 ${T.sans}`,
      }}
    >
      {message}
    </div>
  );
}

export function LoadingBlock() {
  return (
    <div
      aria-hidden
      style={{
        height: 96,
        borderRadius: 6,
        background: T.cream,
        border: `1px solid ${T.rule}`,
      }}
    />
  );
}
