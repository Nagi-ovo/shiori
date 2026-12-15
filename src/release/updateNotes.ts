// What the update notice renders from `notes/<version>.json`.
//
// Since the release after 26.9.26 the file carries the changelog section
// itself under `markdown`, rendered with the in-app changelog's
// MarkdownView — tables and bold leads included. Older files hold only the
// plain-text flattening (group labels, "•" bullets), which is lifted back
// to that renderer's markdown subset; the manifest body falls back the same
// way.

import {
  resolveLanguage,
  SUPPORTED_LANGUAGES,
  type SupportedLanguage,
} from "../i18n/languages";

export type ReleaseNotes = { language: SupportedLanguage; markdown: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Prefer a translated plain note to a richer one the reader may not
// understand. Keep the language with the content for speech and CJK glyphs.
export function notesMarkdownFor(data: unknown, locale: string | undefined): ReleaseNotes | null {
  if (!isRecord(data)) return null;
  const rich = isRecord(data.markdown) ? data.markdown : {};
  for (const language of new Set([resolveLanguage(locale), ...SUPPORTED_LANGUAGES])) {
    const markdown = rich[language];
    if (typeof markdown === "string" && markdown.trim()) return { language, markdown };
    const plain = data[language];
    if (typeof plain === "string" && plain.trim()) {
      return { language, markdown: notesToMarkdown(plain) };
    }
  }
  return null;
}

// The plain-text notes — section labels on their own line, "•" bullets
// under them — lifted to the small markdown subset MarkdownView renders
// (### headings, "-" lists). A prose-only fallback (the manifest body) has
// no bullets and passes through as paragraphs.
export function notesToMarkdown(notes: string): string {
  const lines = notes.replace(/\r\n/g, "\n").split("\n");
  const hasBullets = lines.some((line) => /^\s*[•‣◦·-]\s+/.test(line));
  if (!hasBullets) return notes;
  return lines
    .map((line) => {
      const bullet = /^\s*[•‣◦·-]\s+(.*)$/.exec(line);
      if (bullet) return `- ${bullet[1]}`;
      if (line.trim() === "") return "";
      return `### ${line.trim()}`;
    })
    .join("\n");
}
