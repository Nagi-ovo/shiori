import "../../test/setupDom";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { ReactNode } from "react";
import Dexie from "dexie";
import i18n from "../../i18n";
import { CAPABILITIES } from "../../platform";
import type { WindowCaptionPorts } from "../../platform/windowCaption";
import type { Prefs } from "../store/store";
import { WindowCaption } from "./WindowCaption";

// Dexie may have loaded before setupDom installed IndexedDB. Set its
// dependencies before importing the panel, which opens the drafts store.
Dexie.dependencies.indexedDB = globalThis.indexedDB;
Dexie.dependencies.IDBKeyRange = globalThis.IDBKeyRange;
const { SettingsPanel } = await import("./SettingsPanel");
const { TopBar } = await import("./TopBar");
const { useAppStore, loadInitialPrefs } = await import("../store/store");

beforeAll(async () => {
  await i18n.changeLanguage("en");
});

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

// The page behind the panel: a sibling of Testing Library's container, the
// way the document, tab strip and toolbar sit beside the panel in the app.
function insideInert(element: Element): boolean {
  for (let node: Element | null = element; node; node = node.parentElement) {
    if (node instanceof HTMLElement && node.inert) return true;
  }
  return false;
}

const idleWindow: WindowCaptionPorts = {
  minimize: async () => undefined,
  toggleMaximize: async () => undefined,
  close: async () => undefined,
  isMaximized: async () => false,
  onResized: async () => () => undefined,
};

function mountBackground(): HTMLElement {
  const background = document.createElement("div");
  background.innerHTML = "<button>behind</button>";
  document.body.appendChild(background);
  return background;
}

async function openSettings(caption?: ReactNode) {
  const view = render(
    <>
      <SettingsPanel open onClose={() => undefined} />
      {caption}
    </>,
  );
  // Let the panel take focus and the initial resource sample finish.
  await act(() => new Promise<void>((resolve) => window.setTimeout(resolve, 0)));
  return view;
}

describe("SettingsPanel", () => {
  // The panel says aria-modal="true" but only trapped Tab. A screen reader's
  // browse cursor or a touch swipe walked straight past its last control into
  // the document and toolbar behind the backdrop, and could activate them.
  test("takes the page behind it out of reach while open", () => {
    const background = mountBackground();
    const view = render(<SettingsPanel open onClose={() => undefined} />);
    expect(view.getByRole("dialog")).toBeTruthy();
    expect(background.inert).toBe(true);

    view.rerender(<SettingsPanel open={false} onClose={() => undefined} />);
    expect(background.inert).toBe(false);
  });

  // On Windows the caption buttons are the window's only minimize, maximize
  // and close, mounted beside the app (main.tsx) and painted above every
  // backdrop. Inerting them with the rest of the page left a window that
  // could not be closed or moved off-screen while Settings was open.
  test("leaves the window caption buttons live while open", async () => {
    const view = await openSettings(<WindowCaption ports={idleWindow} />);
    expect(view.getByRole("dialog")).toBeTruthy();
    for (const name of ["Minimize", "Maximize", "Close"]) {
      const button = view
        .getAllByRole("button", { name })
        .find((candidate) => candidate.classList.contains("shioriCaptionButton"));
      expect(button && !insideInert(button)).toBe(true);
    }
  });

  test("closing Settings after a toolbar replacement returns to its live trigger", async () => {
    const toolbar = ({ revision, open }: { revision: number; open: boolean }) => (
      <>
        <TopBar
          key={revision}
          fileName="report.pdf"
          meta="10 pages"
          navigatorOpen={false}
          onOpenShortcuts={() => undefined}
          onOpenSettings={() => undefined}
        />
        <SettingsPanel open={open} onClose={() => undefined} />
      </>
    );
    const view = render(toolbar({ revision: 1, open: false }));
    const settings = () => view.getByRole("button", { name: i18n.t("nav.settings") });
    settings().focus();
    view.rerender(toolbar({ revision: 1, open: true }));
    await act(() => new Promise<void>((resolve) => window.setTimeout(resolve, 0)));
    expect(document.activeElement === view.getByRole("dialog")).toBe(true);
    view.rerender(toolbar({ revision: 2, open: true }));
    view.rerender(toolbar({ revision: 2, open: false }));
    expect(document.activeElement === settings()).toBe(true);
  });
});

describe("Settings choices", () => {
  const key = "shiori:prefs:v1";
  let saved: string | null;
  let previous: Prefs;

  beforeEach(() => {
    saved = localStorage.getItem(key);
    previous = useAppStore.getState().prefs;
    localStorage.removeItem(key);
    useAppStore.setState({ prefs: loadInitialPrefs() });
  });

  afterEach(async () => {
    cleanup();
    useAppStore.setState({ prefs: previous });
    if (saved === null) localStorage.removeItem(key);
    else localStorage.setItem(key, saved);
    await i18n.changeLanguage("en");
  });

  test("one language change keeps focus on the selected language and translates its group", async () => {
    const view = await openSettings();
    const languages = within(view.getByRole("group", { name: "Language" }));
    expect(languages.getByRole("radio", { name: "English", checked: true })).toBeTruthy();
    const japanese = languages.getByRole("radio", { name: "日本語" });
    expect(japanese.closest("[lang]")?.getAttribute("lang")).toBe("ja");
    const changes: string[] = [];
    const observe = (language: string) => {
      changes.push(language);
    };
    i18n.on("languageChanged", observe);
    try {
      japanese.focus();
      fireEvent.click(japanese);
      const translated = within(view.getByRole("group", { name: "表示言語" }));
      const current = translated.getByRole("radio", { name: "日本語", checked: true });
      expect(document.activeElement === current).toBe(true);
      expect(changes).toEqual(["ja"]);
    } finally {
      i18n.off("languageChanged", observe);
    }
  });

  test("chooses the requested theme even when two translated names coincide", async () => {
    const original = i18n.t("settings.themeOptions.Everforest");
    i18n.addResource("en", "translation", "settings.themeOptions.Everforest", "Default");
    try {
      const view = await openSettings();
      const themes = within(view.getByRole("group", { name: "Theme" }));
      const second = themes.getByRole("radio", { name: "Default", checked: false });
      fireEvent.click(second);
      expect(loadInitialPrefs().theme).toBe("Everforest");
      expect(loadInitialPrefs().pdfPaperTone).toBe("Original");
    } finally {
      i18n.addResource("en", "translation", "settings.themeOptions.Everforest", original);
    }
  });

  test("paper color appears only when Custom is selected and exposes one named custom group", async () => {
    const view = await openSettings();
    const paper = within(view.getByRole("group", { name: "PDF paper tone" }));
    const custom = () => view.queryByRole("textbox", { name: "Custom HEX color" });
    expect(custom()).toBeNull();
    fireEvent.click(paper.getByRole("radio", { name: "Custom" }));
    expect(loadInitialPrefs().pdfPaperTone).toBe("Custom");
    expect(view.getAllByRole("group", { name: "Custom PDF paper color" })).toHaveLength(1);
    expect(custom()).toBeTruthy();
    fireEvent.click(paper.getByRole("radio", { name: "Original" }));
    expect(custom()).toBeNull();
  });

  test("remote images require explicit activation even when Always receives focus", async () => {
    const view = await openSettings();
    const group = view.getByRole("group", {
      name: "Remote images",
      description: /expose your IP address/,
    });
    const choices = within(group);
    const always = choices.getByRole("button", { name: "Always", pressed: false });
    always.focus();
    expect(loadInitialPrefs().remoteImagePolicy).toBe("ask");
    fireEvent.click(choices.getByRole("button", { name: "Never" }));
    expect(loadInitialPrefs().remoteImagePolicy).toBe("never");
    expect(choices.getByRole("button", { name: "Never", pressed: true })).toBeTruthy();
  });

  test("terminal choices follow desktop availability and stay independent of the app theme", async () => {
    const view = await openSettings();
    if (!CAPABILITIES.embeddedTerminal) {
      expect(view.queryByRole("group", { name: "Terminal theme" })).toBeNull();
      expect(view.queryByRole("group", { name: "Terminal color mode" })).toBeNull();
      return;
    }
    const mode = within(view.getByRole("group", { name: "Terminal color mode" }));
    const theme = within(view.getByRole("group", { name: "Terminal theme" }));
    fireEvent.click(mode.getByRole("radio", { name: "Dark" }));
    fireEvent.click(theme.getByRole("radio", { name: "Everforest" }));
    expect(loadInitialPrefs()).toMatchObject({
      terminalColorMode: "Dark",
      terminalTheme: "Everforest",
      theme: "Default",
      colorMode: "Light",
    });
    fireEvent.click(theme.getByRole("radio", { name: "Follow app" }));
    expect(loadInitialPrefs().terminalTheme).toBe("Auto");
  });
});
