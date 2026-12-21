import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ShioriLockup } from "../../brand/Mark";
import { changeLanguage, currentLanguage, SUPPORTED_LANGUAGES } from "../../i18n";
import { resolveLanguage } from "../../i18n/languages";
import { MAX_PDF_BYTES, MAX_PDF_PAGES } from "../../pdf/openPolicy";
import { CAPABILITIES, IS_TAURI_DESKTOP, IS_TAURI_MOBILE, openExternalUrl } from "../../platform";
import { WINDOW_CAPTION_HEIGHT } from "../../platform/windowCaption";
import { appVersion } from "../../runtime/version";
import { FEEDBACK_URL } from "../../shared/links";
import { useEffectiveTheme } from "../hooks/useEffectiveTheme";
import type { HomeDocuments } from "../hooks/useHomeDocuments";
import { isShortcutsHotkey } from "../shortcuts/hotkeys";
import { useAppStore } from "../store/store";
import { toast } from "../toast";
import { HomeDocumentList } from "./HomeDocumentList";
import { Ic } from "./icons";
import "./Landing.css";

type Props = {
  onOpen: (files?: File[]) => void | Promise<void>;
  documents: HomeDocuments;
  onOpenChangelog: () => void;
};

export function Landing({ onOpen, documents, onOpenChangelog }: Props) {
  const { t } = useTranslation();
  const openFile = useRef<HTMLButtonElement>(null);
  const guide = useId();
  const [dragging, setDragging] = useState(false);
  const setShowShortcuts = useAppStore((s) => s.setShowShortcuts);
  const empty = !documents.tabs.length && !documents.recent.length && !documents.retry;

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing || !isShortcutsHotkey(e)) return;
      if (document.querySelector("[data-shiori-modal-open]")) return;
      const target = e.target;
      if (target instanceof HTMLElement && (target.matches("input, textarea") || target.isContentEditable)) return;
      e.preventDefault();
      setShowShortcuts(true);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setShowShortcuts]);

  useEffect(() => {
    if (!dragging) return;
    const reset = () => setDragging(false);
    window.addEventListener("blur", reset);
    window.addEventListener("dragend", reset);
    document.addEventListener("visibilitychange", reset);
    return () => {
      window.removeEventListener("blur", reset);
      window.removeEventListener("dragend", reset);
      document.removeEventListener("visibilitychange", reset);
    };
  }, [dragging]);

  function openFeedback() {
    void openExternalUrl(FEEDBACK_URL).catch(() => toast.error(t("toast.linkOpenFailed")));
  }

  return (
    <div
      className="shioriHome"
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return setDragging(false);
        e.preventDefault();
        if (!documents.review) setDragging(true);
      }}
      onDragLeave={(e) => {
        if (e.relatedTarget instanceof window.Node && e.currentTarget.contains(e.relatedTarget)) return;
        setDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        if (documents.review) return;
        // A directory can appear as an entry without a corresponding File.
        // Take both lists before the browser releases the drag data.
        const folder = Array.from(e.dataTransfer.items).some(
          (item) => item.kind === "file" && item.webkitGetAsEntry?.()?.isDirectory,
        );
        const files = Array.from(e.dataTransfer.files);
        if (files.length) void onOpen(files);
        if (folder && !CAPABILITIES.nativePaths) toast.error(t("documentTree.mountUnsupported"));
      }}
    >
      {IS_TAURI_DESKTOP && (
        <div
          data-tauri-drag-region
          style={{ flex: "none", height: CAPABILITIES.customWindowCaption ? WINDOW_CAPTION_HEIGHT : 36 }}
        />
      )}
      <div className="shioriHomeScroll">
        <div className="shioriHomeContent" data-empty={empty || undefined}>
          <header>
            <h1 aria-label={t("app.brand")}>
              <span aria-hidden>
                <ShioriLockup size={empty ? 44 : 36} showSubtitle />
              </span>
            </h1>
          </header>
          <main>
            <div className="shioriHomeCommands">
              <div className="shioriHomeIntake">
                <div className="shioriHomeOpen">
                  <button
                    ref={openFile}
                    type="button"
                    aria-describedby={guide}
                    onClick={() => void onOpen()}
                  >
                    <Ic.viewDocuments width={20} height={20} />
                    {t("landing.openFile")}
                  </button>
                  {!IS_TAURI_MOBILE && <span>{t("landing.dropHint")}</span>}
                </div>
                <div className="shioriHomeGuide" id={guide}>
                  <span>{t("landing.formats")}</span>{" "}
                  <span>{t("landing.pdfLimits", {
                    maxSize: MAX_PDF_BYTES / (1024 * 1024),
                    maxPages: MAX_PDF_PAGES,
                  })}</span>
                </div>
              </div>
              <HomePreferences />
            </div>
            <HomeDocumentList documents={documents} focusOpenFile={() => openFile.current?.focus()} />
          </main>
          <footer>
            <button type="button" onClick={() => setShowShortcuts(true)}>
              {t("shortcuts.title")}
              <kbd>{t("landing.footer.shortcuts")}</kbd>
            </button>
            <button type="button" onClick={openFeedback} title={t("landing.footer.feedbackTitle")}>
              {t("landing.footer.feedback")} <Ic.external width={15} height={15} />
            </button>
            <button type="button" onClick={onOpenChangelog}>
              {t("changelog.title")} <span>{t("landing.footer.version", { version: appVersion })}</span>
            </button>
          </footer>
        </div>
      </div>
      {dragging && !documents.review && (
        <div className="shioriHomeDrop" role="status">
          <span><Ic.fileInput width={22} height={22} />{t("landing.dropTitleActive")}</span>
        </div>
      )}
    </div>
  );
}

function HomePreferences() {
  const { t } = useTranslation();
  const mode = useAppStore((s) => s.prefs.colorMode);
  const dark = useEffectiveTheme(mode) === "dark";
  const setPrefs = useAppStore((s) => s.setPrefs);
  const setShowSettings = useAppStore((s) => s.setShowSettings);
  const theme = t(dark ? "landing.themeToggleToLight" : "landing.themeToggleToDark");
  return (
    <div className="shioriHomePreferences">
      <label>
        <Ic.globe />
        <select
          aria-label={t("settings.language")}
          value={currentLanguage()}
          onChange={(event) => void changeLanguage(resolveLanguage(event.currentTarget.value))}
        >
          {SUPPORTED_LANGUAGES.map((language) => (
            <option key={language} value={language} lang={language}>
              {t(`settings.languageOptions.${language}`)}
            </option>
          ))}
        </select>
        <Ic.chevDown width={15} height={15} />
      </label>
      <button
        type="button"
        aria-label={theme}
        title={theme}
        onClick={() => setPrefs({ colorMode: dark ? "Light" : "Dark" })}
      >
        {dark ? <Ic.sun /> : <Ic.moon />}
      </button>
      <button
        type="button"
        aria-label={t("nav.settings")}
        title={t("nav.settings")}
        onClick={() => setShowSettings(true)}
      >
        <Ic.settings />
      </button>
    </div>
  );
}
