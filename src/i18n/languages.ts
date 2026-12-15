// Shared by UI detection and the release parser without starting i18next.
export const SUPPORTED_LANGUAGES = ["en", "zh", "ja"] as const;
export type SupportedLanguage = (typeof SUPPORTED_LANGUAGES)[number];
export const DEFAULT_LANGUAGE: SupportedLanguage = SUPPORTED_LANGUAGES[0];

export function resolveLanguage(tag: string | undefined): SupportedLanguage {
  const base = tag?.split("-", 1)[0]?.toLowerCase();
  return SUPPORTED_LANGUAGES.find((language) => language === base) ?? DEFAULT_LANGUAGE;
}
