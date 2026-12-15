// Run with bun scripts/subset-interface-fonts.ts after adding new CJK glyphs.
// Keep only controls, leaving full document coverage to the PDF fonts.
import { createRequire } from "node:module";
import { readFile, writeFile } from "node:fs/promises";
import ja from "../src/i18n/locales/ja.json";
import zh from "../src/i18n/locales/zh.json";

const subset: unknown = createRequire(import.meta.url)("subset-font");
if (typeof subset !== "function") throw new TypeError("Expected a font subsetter");

const fonts = new URL("../src/assets/fonts/", import.meta.url);
for (const [region, dictionary] of Object.entries({ JP: ja, SC: zh })) {
  const text = JSON.stringify(dictionary);
  const glyphs = new Set(text.match(/[\u3000-\u30ff\u3400-\u9fff\uff00-\uffef]/gu));
  const characters = [...glyphs].sort().join("");
  for (const weight of ["Regular", "Bold"]) {
    const source = new URL(`NotoSans${region}-${weight}.otf`, fonts);
    const output = new URL(`ui/Interface${region}-${weight}.woff2`, fonts);
    const bytes: unknown = await subset(await readFile(source), characters, {
      targetFormat: "woff2",
    });
    if (!(bytes instanceof Uint8Array)) throw new TypeError("Expected font bytes");
    await writeFile(output, bytes);
  }
}
