import fontkit from "@pdf-lib/fontkit";
import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import ja from "../../src/i18n/locales/ja.json";
import zh from "../../src/i18n/locales/zh.json";

// A machine with only Latin fonts still needs every interface action,
// including the language switcher. Run bun scripts/subset-interface-fonts.ts
// when a translation introduces a missing character.
for (const [region, dictionary] of Object.entries({ JP: ja, SC: zh })) {
  const characters = new Set(
    JSON.stringify(dictionary).match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u3000-\u303f\uff00-\uffef]/gu),
  );
  for (const weight of ["Regular", "Bold"]) {
    test(`${region} ${weight} covers the localized controls on systems without CJK fonts`, async () => {
      const url = new URL(
        `../../src/assets/fonts/ui/Interface${region}-${weight}.woff2`,
        import.meta.url,
      );
      const font = fontkit.create(await readFile(url));
      const glyphs = new Set(font.characterSet);
      expect(font.postscriptName).toBe(`NotoSans${region}-${weight}`);
      expect(glyphs.has(65)).toBe(false);
      const missing = [...characters].filter((character) => {
        const code = character.codePointAt(0);
        return code === undefined || !glyphs.has(code);
      });
      expect(missing).toEqual([]);
    });
  }
}
