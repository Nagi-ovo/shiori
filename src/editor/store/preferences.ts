import type { ExternalTerminalId } from "../../platform/externalTerminal";
import { normalizeHexColor } from "../../design/color";
import {
  DEFAULT_MARKDOWN_APPEARANCE,
  normalizeMarkdownAppearance,
  normalizeRecentMarkdownFonts,
  type MarkdownAppearance,
  type MarkdownFontChoice,
} from "../../documents/markdownAppearance";

export type PrefsColorMode = "Auto" | "Light" | "Dark";
export type PrefsTheme = "Default" | "Everforest";
export type PrefsTerminalTheme = "Auto" | PrefsTheme;
export type PrefsExternalTerminalId = ExternalTerminalId;
export type PrefsMargin = "Tight" | "Comfortable" | "Roomy";
export type RemoteImagePolicy = "ask" | "always" | "never";
export type PrefsPdfPaperTone = "Original" | "Everforest" | "Custom";

export type Prefs = {
  colorMode: PrefsColorMode;
  theme: PrefsTheme;
  accentColor: string | null;
  terminalColorMode: PrefsColorMode;
  terminalTheme: PrefsTerminalTheme;
  preferredExternalTerminalId: PrefsExternalTerminalId | null;
  serifAccents: boolean;
  pageMargin: PrefsMargin;
  pdfPaperTone: PrefsPdfPaperTone;
  pdfPaperCustomColor: string;
  preRenderThumbs: boolean;
  /** The desktop navigator persists across launches. Mobile uses per-tab showThumbs. */
  showNavigator: boolean;
  navigatorView: "documents" | "outline" | "pages" | "marks";
  /** Preferred gutter width in pixels. Each window fits it to its viewport. */
  navigatorWidth: number;
  remoteImagePolicy: RemoteImagePolicy;
  browserPersistSession: boolean;
  /** Animate annotation creation/replay in every supported PDF workflow. */
  annotationAnimations: boolean;
  /** Show callout follow-up only when a supported local agent CLI is present. */
  showCalloutFollowUp: boolean;
  markdownAppearance: MarkdownAppearance;
  recentMarkdownFonts: MarkdownFontChoice[];
  /** Shared by all annotation color pickers, newest first. */
  recentColors: string[];
  lastSeenChangelogVersion?: string;
};

const RECENT_COLORS_MAX = 6;
const PREFS_KEY = "shiori:prefs:v1";

const DEFAULT_PREFS: Prefs = {
  colorMode: "Light",
  theme: "Default",
  accentColor: null,
  terminalColorMode: "Auto",
  terminalTheme: "Auto",
  preferredExternalTerminalId: null,
  serifAccents: true,
  pageMargin: "Comfortable",
  pdfPaperTone: "Original",
  pdfPaperCustomColor: "#efebd4",
  preRenderThumbs: true,
  showNavigator: false,
  navigatorView: "pages",
  navigatorWidth: 236,
  remoteImagePolicy: "ask",
  browserPersistSession: true,
  annotationAnimations: true,
  showCalloutFollowUp: true,
  markdownAppearance: { ...DEFAULT_MARKDOWN_APPEARANCE },
  recentMarkdownFonts: [],
  recentColors: [],
};

function isSettingsObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function recentSwatches(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const colors = new Set<string>();
  for (const candidate of value) {
    const hex = normalizeHexColor(candidate);
    if (hex) colors.add(hex);
    if (colors.size === RECENT_COLORS_MAX) break;
  }
  return Array.from(colors);
}

function parsePrefsV1(raw: string): Prefs {
  const parsed: unknown = JSON.parse(raw);
  if (!isSettingsObject(parsed)) return DEFAULT_PREFS;
  const legacyTheme = migrateLegacyTheme(parsed.theme);
  const legacyTerminalTheme = migrateLegacyTerminalTheme(parsed.terminalTheme);
  const { navigatorView, navigatorWidth, pageMargin, lastSeenChangelogVersion } =
    parsed;
  return {
    colorMode: isPrefsColorMode(parsed.colorMode)
      ? parsed.colorMode
      : legacyTheme.colorMode,
    theme: isPrefsTheme(parsed.theme) ? parsed.theme : legacyTheme.theme,
    accentColor: normalizeHexColor(parsed.accentColor),
    terminalColorMode: isPrefsColorMode(parsed.terminalColorMode)
      ? parsed.terminalColorMode
      : legacyTerminalTheme.terminalColorMode,
    terminalTheme: isPrefsTerminalTheme(parsed.terminalTheme)
      ? parsed.terminalTheme
      : legacyTerminalTheme.terminalTheme,
    preferredExternalTerminalId: isPrefsExternalTerminalId(
      parsed.preferredExternalTerminalId,
    )
      ? parsed.preferredExternalTerminalId
      : null,
    pdfPaperTone: isPrefsPdfPaperTone(parsed.pdfPaperTone)
      ? parsed.pdfPaperTone
      : DEFAULT_PREFS.pdfPaperTone,
    pdfPaperCustomColor:
      normalizeHexColor(parsed.pdfPaperCustomColor) ??
      DEFAULT_PREFS.pdfPaperCustomColor,
    remoteImagePolicy: isRemoteImagePolicy(parsed.remoteImagePolicy)
      ? parsed.remoteImagePolicy
      : DEFAULT_PREFS.remoteImagePolicy,
    browserPersistSession:
      typeof parsed.browserPersistSession === "boolean"
        ? parsed.browserPersistSession
        : DEFAULT_PREFS.browserPersistSession,
    annotationAnimations:
      typeof parsed.annotationAnimations === "boolean"
        ? parsed.annotationAnimations
        : typeof parsed.liveOverlayAnimations === "boolean"
          ? parsed.liveOverlayAnimations
          : DEFAULT_PREFS.annotationAnimations,
    showCalloutFollowUp:
      typeof parsed.showCalloutFollowUp === "boolean"
        ? parsed.showCalloutFollowUp
        : DEFAULT_PREFS.showCalloutFollowUp,
    markdownAppearance: normalizeStoredMarkdownAppearance(
      parsed.markdownAppearance,
      parsed.markdownHeadingColor,
    ),
    recentMarkdownFonts: normalizeRecentMarkdownFonts(
      parsed.recentMarkdownFonts,
    ),
    serifAccents:
      typeof parsed.serifAccents === "boolean"
        ? parsed.serifAccents
        : DEFAULT_PREFS.serifAccents,
    pageMargin:
      pageMargin === "Tight" || pageMargin === "Comfortable" || pageMargin === "Roomy"
        ? pageMargin
        : DEFAULT_PREFS.pageMargin,
    preRenderThumbs:
      typeof parsed.preRenderThumbs === "boolean"
        ? parsed.preRenderThumbs
        : DEFAULT_PREFS.preRenderThumbs,
    showNavigator:
      typeof parsed.showNavigator === "boolean"
        ? parsed.showNavigator
        : DEFAULT_PREFS.showNavigator,
    navigatorView:
      navigatorView === "documents" ||
      navigatorView === "outline" ||
      navigatorView === "pages" ||
      navigatorView === "marks"
        ? navigatorView
        : DEFAULT_PREFS.navigatorView,
    navigatorWidth:
      typeof navigatorWidth === "number" &&
      Number.isFinite(navigatorWidth) &&
      navigatorWidth > 0
        ? navigatorWidth
        : DEFAULT_PREFS.navigatorWidth,
    recentColors: recentSwatches(parsed.recentColors),
    ...(typeof lastSeenChangelogVersion === "string" && { lastSeenChangelogVersion }),
  };
}

// A removed key means the user cleared settings. Failed access means we
// should keep working with the current window's preferences instead.
function readPrefs(): Prefs | null {
  let raw: string | null;
  try {
    if (typeof localStorage === "undefined") return null;
    raw = localStorage.getItem(PREFS_KEY);
  } catch {
    return null;
  }
  if (raw === null) return DEFAULT_PREFS;
  try {
    return parsePrefsV1(raw);
  } catch {
    return DEFAULT_PREFS;
  }
}

export function loadInitialPrefs(): Prefs {
  return readPrefs() ?? DEFAULT_PREFS;
}

function normalizeStoredMarkdownAppearance(
  value: unknown,
  legacyHeadingColor: unknown,
): MarkdownAppearance {
  const appearance = normalizeMarkdownAppearance(value);
  const hasNestedHeadingColor =
    value !== null &&
    typeof value === "object" &&
    Object.hasOwn(value, "headingColor");
  if (hasNestedHeadingColor) return appearance;
  const migrated = normalizeHexColor(legacyHeadingColor);
  return migrated ? { ...appearance, headingColor: migrated } : appearance;
}

function migrateLegacyTheme(value: unknown): Pick<Prefs, "colorMode" | "theme"> {
  if (value === "Auto") return { colorMode: "Auto", theme: "Default" };
  if (value === "Paper") return { colorMode: "Light", theme: "Default" };
  if (value === "Night") return { colorMode: "Dark", theme: "Default" };
  if (value === "Everforest") return { colorMode: "Auto", theme: "Everforest" };
  return { colorMode: DEFAULT_PREFS.colorMode, theme: DEFAULT_PREFS.theme };
}

function migrateLegacyTerminalTheme(
  value: unknown,
): Pick<Prefs, "terminalColorMode" | "terminalTheme"> {
  if (value === "Paper") return { terminalColorMode: "Light", terminalTheme: "Default" };
  if (value === "Night") return { terminalColorMode: "Dark", terminalTheme: "Default" };
  if (value === "Everforest") return { terminalColorMode: "Auto", terminalTheme: "Everforest" };
  if (value === "Auto") return { terminalColorMode: "Auto", terminalTheme: "Auto" };
  return {
    terminalColorMode: DEFAULT_PREFS.terminalColorMode,
    terminalTheme: DEFAULT_PREFS.terminalTheme,
  };
}

function isPrefsColorMode(value: unknown): value is PrefsColorMode {
  return value === "Auto" || value === "Light" || value === "Dark";
}

function isPrefsTheme(value: unknown): value is PrefsTheme {
  return value === "Default" || value === "Everforest";
}

function isPrefsPdfPaperTone(value: unknown): value is PrefsPdfPaperTone {
  return value === "Original" || value === "Everforest" || value === "Custom";
}

function isPrefsTerminalTheme(value: unknown): value is PrefsTerminalTheme {
  return value === "Auto" || isPrefsTheme(value);
}

function isRemoteImagePolicy(value: unknown): value is RemoteImagePolicy {
  return value === "ask" || value === "always" || value === "never";
}

function isPrefsExternalTerminalId(
  value: unknown,
): value is PrefsExternalTerminalId {
  return (
    value === "terminal" ||
    value === "ghostty" ||
    value === "iterm2" ||
    value === "wezterm" ||
    value === "windowsTerminal" ||
    value === "systemTerminal"
  );
}

type PreferenceUpdate = { current: Prefs } & (
  | { kind: "settings"; patch: Partial<Prefs> }
  | { kind: "color"; hex: string }
);

/**
 * Each window keeps only its unsaved changes. Merge them into the latest
 * preferences on every write so another window's unrelated edits survive.
 * A recent color is a move to the front of the list, even when retrying.
 */
export function createPreferenceWriter() {
  let pending: Partial<Prefs> = {};
  let colors: string[] = [];
  return function updatePrefs(change: PreferenceUpdate): Prefs {
    const stored = readPrefs();
    const base = stored ?? change.current;
    if (change.kind === "color") {
      colors = recentSwatches([change.hex, ...colors]);
    } else {
      const patch = { ...change.patch };
      if (Object.hasOwn(patch, "accentColor")) {
        patch.accentColor = normalizeHexColor(patch.accentColor);
      }
      if (Object.hasOwn(patch, "pdfPaperCustomColor")) {
        patch.pdfPaperCustomColor =
          normalizeHexColor(patch.pdfPaperCustomColor) ??
          pending.pdfPaperCustomColor ??
          base.pdfPaperCustomColor;
      }
      if (Object.hasOwn(patch, "recentColors")) {
        colors = [];
        patch.recentColors = recentSwatches(patch.recentColors);
      }
      pending = { ...pending, ...patch };
    }

    const next = { ...base, ...pending };
    if (colors.length > 0) {
      next.recentColors = recentSwatches([...colors, ...next.recentColors]);
    }
    if (stored === null) return next;
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(next));
      pending = {};
      colors = [];
    } catch {
      // Keep changes live and retry them on this window's next edit.
    }
    return next;
  };
}
