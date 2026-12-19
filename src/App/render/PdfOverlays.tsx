import { useCallback, useRef, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { T } from "../../design/tokens";
import { PDF_INPUT_ACCEPT } from "../../documents/types";
import { PageIndicatorPill } from "../../editor/components/PageIndicatorPill";
import { useReaderModeFocus } from "../../editor/components/readerModeFocus";
import { ToastHost } from "../../editor/components/ToastHost";
import { type ExportedSnapshot } from "../../editor/export/exportStatus";
import { useAppStore, useEditorStore } from "../../editor/store/store";
import type { PdfDocument } from "../../pdf/engine/types";
import { CAPABILITIES } from "../../platform";
import { WINDOW_CAPTION_HEIGHT } from "../../platform/windowCaption";
import {
  setLastExport,
  updateTab,
  useWorkspace,
  workspaceStore,
} from "../../workspace/appWorkspace";
import {
  decideDraft,
  openOriginal,
  type DraftDecisionPorts,
} from "../../workspace/draftDecisions";
import { resolvePdfDraft } from "../../workspace/intake/pdfRecovery";
import { AppDialogs } from "./AppDialogs";
import type { AppScreenProps } from "./AppScreen";
import { FILE_INPUT_A11Y, FILE_INPUT_STYLE, openPickedFiles } from "./fileInput";
import { MobilePdfChromeToggle } from "./MobilePdfChromeToggle";
import { PdfDraftStatusBar } from "./PdfDraftController";
import { DocumentPicker } from "./WindowOverlays";

type Props = Pick<
  AppScreenProps,
  | "isMobile"
  | "changelog"
  | "update"
  | "canvas"
  | "encryptedPdf"
  | "acquisition"
  | "mergePicker"
  | "getActiveEditorStore"
  | "openPlatformPath"
  | "fileInputRef"
  | "insertPdfInputRef"
  | "passwordDialog"
  | "storageFocusKey"
  | "setStorageFocusKey"
> & {
  doc: PdfDocument;
  /** The top safe-area inset the reader-mode exit button clears. */
  readerModeSafeTop: string;
};

/**
 * The reader-mode exit, draft status bar, dialogs, toasts and hidden
 * pickers. Only mounted with an open PDF, so `doc` is always present.
 */
export function PdfOverlays({
  isMobile,
  changelog,
  update,
  canvas,
  encryptedPdf,
  acquisition,
  mergePicker,
  getActiveEditorStore,
  openPlatformPath,
  fileInputRef,
  insertPdfInputRef,
  passwordDialog,
  storageFocusKey,
  setStorageFocusKey,
  doc,
  readerModeSafeTop,
}: Props) {
  const { t } = useTranslation();
  const readerMode = useEditorStore((s) => s.readerMode);
  const setReaderMode = useEditorStore((s) => s.setReaderMode);
  const exitButtonRef = useRef<HTMLButtonElement | null>(null);
  useReaderModeFocus({
    readerMode,
    isMobile,
    exitButtonRef,
  });
  const showExport = useAppStore((s) => s.showExport);
  const setShowExport = useAppStore((s) => s.setShowExport);
  const showSettings = useAppStore((s) => s.showSettings);
  const setShowSettings = useAppStore((s) => s.setShowSettings);
  const showShortcuts = useAppStore((s) => s.showShortcuts);
  const setShowShortcuts = useAppStore((s) => s.setShowShortcuts);
  const showGoToPage = useAppStore((s) => s.showGoToPage);
  const setShowGoToPage = useAppStore((s) => s.setShowGoToPage);
  const showFind = useAppStore((s) => s.showFind);
  const setShowFind = useAppStore((s) => s.setShowFind);
  const activeHash = useWorkspace((state) => state.session.activeHash);
  const activeTabId = useWorkspace((state) => state.activeTabId);
  const pendingRestore = useWorkspace((state) => state.session.pendingRestore);
  const deferredDraft = useWorkspace((state) => state.session.deferredDraft);
  const restoredDraft = useWorkspace((state) => state.session.restoredDraft);

  const markExportSaved = useCallback(
    (result: {
      path: string;
      platform: "desktop" | "web" | "mobile";
      completeDocument: boolean;
      snapshotKey: string;
    }) => {
      if (!activeHash || !result.completeDocument) return;
      const next: ExportedSnapshot = {
        documentHash: activeHash,
        snapshotKey: result.snapshotKey,
        exportedAt: Date.now(),
        path: result.path,
        platform: result.platform,
      };
      setLastExport(next);
      // Write it straight to the tab too. persistActivePdfSession is the only
      // other writer and it runs on tab switch — so a reader who exports and
      // then quits without ever switching tabs had nothing persisted, and the
      // next launch called the document unexported: dirty dot still lit, and
      // a bogus "closed without exporting" warning on close. Warnings that
      // cry wolf stop being read, which defeats the point of tracking this.
      if (activeTabId) {
        updateTab(activeTabId, (tab) => ({
          ...tab,
          hash: activeHash ?? tab.hash,
          lastExport: next,
          updatedAt: Date.now(),
        }));
      }
    },
    [activeHash, activeTabId],
  );

  const draftPorts: DraftDecisionPorts = {
    store: workspaceStore(),
    editor: getActiveEditorStore,
    resolve: resolvePdfDraft,
  };

  // The exit button floats in the top-right corner, which on Windows belongs
  // to the caption buttons; drop below them there.
  const exitTop = `calc(${
    14 + (CAPABILITIES.customWindowCaption ? WINDOW_CAPTION_HEIGHT : 0)
  }px + ${readerModeSafeTop})`;

  return (
    <>
      <style>{`.shioriReaderExit:focus-visible { outline: 2px solid ${T.accentText}; outline-offset: 2px; }`}</style>
      <div role="status" aria-live="polite" style={READER_STATUS_SR_ONLY}>
        {readerMode ? t("nav.readerModeEntered", { action: t(isMobile ? "nav.pdfChromeExpand" : "nav.readerModeExit") }) : ""}
      </div>
      {isMobile && readerMode ? (
        <MobilePdfChromeToggle
          collapsed
          fixed
          topInset={exitTop}
          buttonRef={exitButtonRef}
          onClick={() => setReaderMode(false)}
        />
      ) : readerMode ? (
        <button
          ref={exitButtonRef}
          type="button"
          className="shioriPrintHide shioriReaderExit"
          onClick={() => setReaderMode(false)}
          title={t("nav.readerModeExit")}
          aria-label={t("nav.readerModeExit")}
          aria-keyshortcuts="Escape"
          style={{
            position: "fixed",
            top: exitTop,
            right: "calc(14px + var(--shiori-safe-right, 0px))",
            width: 44,
            height: 44,
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            border: `1px solid ${T.rule}`,
            background: T.cream,
            color: T.ink2,
            borderRadius: 999,
            cursor: "pointer",
            padding: 0,
            zIndex: 50,
            boxShadow: "0 6px 18px rgba(20,16,10,0.18)",
            opacity: 0.9,
          }}
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
          >
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </button>
      ) : null}
      {/* Phones have no status bar to read the page number off; the
          pill floats over the document while scrolling instead. Same
          reader-mode guard as the bar it replaces — reader mode has
          never shown a page readout. */}
      {readerMode ? null : <PageIndicatorPill />}
      {readerMode ? null : (
        <PdfDraftStatusBar
          key={activeTabId}
          onOpenStorage={() => {
            setStorageFocusKey((n) => n + 1);
            setShowSettings(true);
          }}
          restoredDraft={
            restoredDraft
              ? {
                  committedModel: restoredDraft.committedModel,
                  lastTouched: restoredDraft.draft.lastTouched,
                }
              : null
          }
          draftSetAside={deferredDraft !== null && pendingRestore === null}
          onOpenOriginal={() => {
            if (restoredDraft) openOriginal({ ...draftPorts, notice: restoredDraft });
          }}
          onRestoreSetAsideDraft={() => {
            if (deferredDraft) void decideDraft({ ...draftPorts, draft: deferredDraft, action: "recall" });
          }}
        />
      )}
      <AppDialogs
        showChangelog={changelog.showChangelog}
        closeChangelog={changelog.closeChangelog}
        openChangelog={changelog.openChangelog}
        canvasWarning={canvas.canvasWarning}
        closeCanvasWarning={canvas.closeCanvasWarning}
        retryCanvasWarning={canvas.retryCanvasWarning}
        showEncryptedPdfWarning={
          encryptedPdf.encryptedPdfWarningHash !== null &&
          encryptedPdf.encryptedPdfWarningHash === activeHash
        }
        closeEncryptedPdfWarning={encryptedPdf.closeEncryptedPdfWarning}
        restrictedPdfEdits={encryptedPdf.restricted}
        showExport={showExport}
        setShowExport={setShowExport}
        markExportSaved={markExportSaved}
        openPlatformPath={openPlatformPath}
        showSettings={showSettings}
        setShowSettings={setShowSettings}
        storageFocusKey={storageFocusKey}
        updateCheckState={update.updateCheckState}
        updateCheckError={update.updateCheckError}
        runUpdateCheck={update.runUpdateCheck}
        pendingUpdate={update.pendingUpdate}
        setPendingUpdate={update.setPendingUpdate}
        showShortcuts={showShortcuts}
        setShowShortcuts={setShowShortcuts}
        showGoToPage={showGoToPage}
        setShowGoToPage={setShowGoToPage}
        doc={doc}
        showFind={showFind}
        setShowFind={setShowFind}
        draftPrompt={pendingRestore && {
          draft: pendingRestore,
          onDecide: (action) => void decideDraft({ ...draftPorts, draft: pendingRestore, action }),
        }}
      />
      <ToastHost />
      <DocumentPicker
        inputRef={fileInputRef}
        onChange={openPickedFiles(acquisition.openFiles)}
      />
      <input
        ref={insertPdfInputRef}
        type="file"
        accept={PDF_INPUT_ACCEPT}
        style={FILE_INPUT_STYLE}
        {...FILE_INPUT_A11Y}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          mergePicker.fromInput(file);
        }}
      />
      {passwordDialog}
    </>
  );
}

const READER_STATUS_SR_ONLY: CSSProperties = {
  position: "absolute",
  width: 1,
  height: 1,
  padding: 0,
  margin: -1,
  overflow: "hidden",
  clip: "rect(0, 0, 0, 0)",
  whiteSpace: "nowrap",
  border: 0,
};
