import i18n from "i18next";
import LanguageDetector from "i18next-browser-languagedetector";
import { initReactI18next } from "react-i18next";
import { k } from "../platform/keys";
import en from "./locales/en.json";
import zh from "./locales/zh.json";
import ja from "./locales/ja.json";

import {
  DEFAULT_LANGUAGE,
  resolveLanguage,
  SUPPORTED_LANGUAGES,
  type SupportedLanguage,
} from "./languages";

export { DEFAULT_LANGUAGE, SUPPORTED_LANGUAGES, type SupportedLanguage };

const STORAGE_KEY = "shiori:lang:v1";

// Locale strings carry Mac key glyphs (⌘⇧⌥) as the design tokens; convert
// them to Ctrl/Shift/Alt labels for Windows/Linux on every translation so no
// individual call site can forget to. k() is the identity on macOS.
const platformKeysPostProcessor = {
  type: "postProcessor" as const,
  name: "platformKeys",
  process: (value: string): string => k(value),
};

void i18n
  .use(LanguageDetector)
  .use(platformKeysPostProcessor)
  .use(initReactI18next)
  .init({
    resources: {
      en: { translation: en },
      zh: { translation: zh },
      ja: { translation: ja },
    },
    fallbackLng: DEFAULT_LANGUAGE,
    supportedLngs: [...SUPPORTED_LANGUAGES],
    load: "languageOnly",
    nonExplicitSupportedLngs: true,
    detection: {
      order: ["localStorage", "navigator", "htmlTag"],
      lookupLocalStorage: STORAGE_KEY,
      caches: ["localStorage"],
    },
    interpolation: {
      escapeValue: false,
    },
    postProcess: ["platformKeys"],
    returnNull: false,
  })
  .then(() => syncDocumentLang());

// Regional font fallback and screen readers both need the resolved UI language.
function syncDocumentLang(): void {
  if (typeof document === "undefined") return;
  document.documentElement.lang = currentLanguage();
}

i18n.on("languageChanged", syncDocumentLang);

export function changeLanguage(lng: SupportedLanguage): Promise<unknown> {
  return i18n.changeLanguage(lng);
}

export function currentLanguage(): SupportedLanguage {
  return resolveLanguage(i18n.resolvedLanguage ?? i18n.language);
}

export default i18n;
