// Design tokens — cool-white paper palette with a #3388BB accent.
// UI type styles and regional fallbacks live in styles/fontStacks.css.
//
// Colour tokens are CSS custom properties resolved at paint time, so
// changing the theme (see design/theme.ts) simply rewrites them on
// `:root` — no React re-render required. Anything using `T.paper` in
// an inline style effectively becomes `background: var(--opx-paper)`.
//
// Note: the token named `cream` is historical. In the cool palette it's
// the slightly darker panel surface (soft off-white with a faint blue
// cast) — not a warm cream. The name is kept to avoid touching every
// consumer; the palette file is the source of truth for the value.

// Fixed identity colors for public brand assets, the shipped app icon, and
// splash artwork. In-app ShioriTile badges use the live UI accent instead.
export const SHIORI_BRAND = {
  accent: "#3388bb",
  onAccent: "#eef3f8",
} as const;

// Inert document tools can still paint over a dialog. Keep window surfaces
// above the document and its popovers, including the recent-file tooltip
// at 100. Settings can itself open a dialog. Captions and toasts stay live.
export const WINDOW_LAYERS = Object.freeze({
  settings: 110,
  dialog: 120,
  caption: 130,
  toast: 140,
});

export const T = {
  paper: "var(--opx-paper)",
  cream: "var(--opx-cream)",
  surface: "var(--opx-surface)",
  ink: "var(--opx-ink)",
  ink2: "var(--opx-ink2)",
  dim: "var(--opx-dim)",
  dim2: "var(--opx-dim2)",
  rule: "var(--opx-rule)",
  ruleSoft: "var(--opx-ruleSoft)",
  soft: "var(--opx-soft)",
  tint: "var(--opx-tint)",
  hoverTint: "var(--opx-hoverTint)",
  highlight: "var(--opx-highlight)",
  highlightSoft: "var(--opx-highlightSoft)",
  noteY: "var(--opx-noteY)",
  noteShadow: "var(--opx-noteShadow)",
  rect: "var(--opx-rect)",
  rectGhost: "var(--opx-rectGhost)",
  // Brand accent — the Shiori blue (#3388BB in light mode).
  //   accent       — the primary accent, use for brand tile, selected
  //                  states, primary CTAs, focus rings.
  //   accentText   — accessible accent for links and ordinary-size text.
  //   onAccent     — accessible text/icons on a solid accent background.
  //   logoOnAccent — white-first ink for the Shiori glyph; flips only when
  //                  the accent is too light for 3:1 UI contrast.
  //   accentDeep   — the hover / pressed shade toward the current theme ink.
  //   accentSoft   — a translucent accent for subtle fills (~12% alpha).
  //   accentGhost  — an even softer wash for hover highlights (~6% alpha).
  accent: "var(--opx-accent)",
  accentText: "var(--opx-accentText)",
  onAccent: "var(--opx-onAccent)",
  logoOnAccent: "var(--opx-logoOnAccent)",
  accentDeep: "var(--opx-accentDeep)",
  accentSoft: "var(--opx-accentSoft)",
  accentGhost: "var(--opx-accentGhost)",
  // Fixed public-brand colours. In-app square badges intentionally use the
  // live accent/onAccent pair; these remain for the app icon and splash art.
  brandAccent: SHIORI_BRAND.accent,
  brandOnAccent: SHIORI_BRAND.onAccent,
  // Complete font shorthands keep headings and controls consistent across scripts.
  screenTitle: "var(--opx-type-screen-title)",
  title: "var(--opx-type-title)",
  section: "var(--opx-type-section)",
  label: "var(--opx-type-label)",
  hint: "var(--opx-type-hint)",
  control: "var(--opx-type-control)",
  sans: "var(--opx-font-sans)",
  mono: "var(--opx-font-mono)",
  // What the user reads and writes (PDF text boxes; Markdown goes through
  // markdownFontFamilyCss) stays out of the UI face.
  readingSans: "var(--opx-font-reading-sans)",
  readingMono: "var(--opx-font-reading-mono)",
  // Only the five letters in the Shiori wordmark are bundled.
  klee: "'Klee One', var(--opx-font-sans)",
  // User-facing Text overlay body. Lead with Times because arXiv/LaTeX
  // papers commonly embed Times-compatible faces, and
  // macOS' Times is closer to that PDF look than Times New Roman.
  // Export still uses PDF StandardFonts TimesRoman / TimesRomanBold.
  bodySerif:
    "'Times', 'Times New Roman', 'Liberation Serif', 'Nimbus Roman', 'Charter', 'Iowan Old Style', Georgia, serif",
} as const;

export type Tokens = typeof T;
