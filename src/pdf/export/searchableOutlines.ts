// Keep the same Noto outlines as the page-path fallback, with one named
// Type3 stencil per glyph so that readers can search the actual paint.
// The ordinary FreeText/annotation appearance path stays independent.
import type { Font, Glyph } from "@pdf-lib/fontkit";
import {
  PDFHexString, TextRenderingMode, beginText, endText, fill, popGraphicsState,
  pushGraphicsState, setCharacterSpacing, setCharacterSqueeze, setFillingColor,
  setFontAndSize, setTextMatrix, setTextRenderingMode, setTextRise, setWordSpacing,
  showText, type PDFPage, type PDFRef, type RGB,
} from "pdf-lib";
import { allowsSubsetEmbedding, fontOs2 } from "./fonts/fontPermissions";
import { glyphPathOperators, pathTextRuns, SYNTHETIC_ITALIC_SHEAR, type PathTextFont } from "./vectorText";

type Cell = { char: string; glyph: Glyph; bold: boolean; width: number; box: number[] };

// Fontkit caches glyphs by id. Its codePoints can describe a previous use
// (e.g. ﬁ instead of fi), so match against the actual input. Only group
// Latin letters when shaping them alone proves the same ligature.
function glyphLabel(face: Font, glyph: Glyph, chars: string[], start: number) {
  const first = chars[start];
  if (!first || !glyph.id) return null;
  if (glyph.id === face.glyphForCodePoint(first.codePointAt(0)!).id) return first;
  // Noto KR substitutes a wider blank between Hangul words. Keep its
  // shaped advance without labeling any visible alternate as a space.
  if (first === " " && !glyphPathOperators(glyph.path, 0, 0, 1, 0).length) return first;
  for (let length = 2; length <= 4 && start + length <= chars.length; length++) {
    const label = chars.slice(start, start + length).join("");
    if (!/^[a-z]+$/i.test(label)) return null;
    const { glyphs } = face.layout(label);
    if (glyphs.length === 1 && glyphs[0]!.id === glyph.id) return label;
  }
  return null;
}

// Prove every label and position before adding anything to the page.
// Marks and complex shaping keep their original positioned path rendering.
function outlineCells(font: PathTextFont, text: string, shear: number): Cell[] | null {
  const cells: Cell[] = [];
  for (const run of pathTextRuns(font, text)) {
    const face = run.font;
    const style = fontOs2(face);
    if (face.unitsPerEm !== 1000 || !allowsSubsetEmbedding(style)) return null;
    const bold = (style?.usWeightClass ?? 0) >= 600 || !!style?.fsSelection?.bold;
    const chars = Array.from(run.text);
    const { glyphs, positions, direction } = face.layout(run.text);
    if (direction === "rtl") return null;
    let start = 0;
    for (const [i, glyph] of glyphs.entries()) {
      const char = glyphLabel(face, glyph, chars, start);
      if (!char) return null;
      start += Array.from(char).length;
      const { xAdvance: width, xOffset, yOffset, yAdvance } = positions[i]!;
      if (xOffset || yOffset || yAdvance || !Number.isInteger(width) || width <= 0) return null;
      const { minX, minY, maxX, maxY } = glyph.path.cbox;
      let box = [
        Math.floor(minX + minY * shear), Math.floor(minY),
        Math.ceil(maxX + maxY * shear), Math.ceil(maxY),
      ];
      if (!box.every(Number.isFinite)) {
        if (!/^\s$/u.test(char)) return null;
        box = [0, 0, 0, 0];
      }
      cells.push({ char, glyph, width, box, bold });
    }
    if (start !== chars.length) return null;
  }
  return cells;
}

const hex = (n: number) => n.toString(16).padStart(2, "0");

function stencilRun(page: PDFPage, cells: Cell[], shear: number) {
  const ctx = page.doc.context;
  const stream = (program: string) => ctx.register(ctx.flateStream(program));
  const procs: Record<string, PDFRef> = {};
  const labels: string[] = [];
  const widths: number[] = [];
  const codes = new Map<string, string>();
  const bounds = [0, 0, 0, 0];
  let encoded = "";
  for (const { char, glyph, width, box } of cells) {
    // Kerning may give the same glyph different advances within one line.
    const key = char + "/" + width;
    let code = codes.get(key);
    if (!code) {
      code = hex(33 + codes.size);
      codes.set(key, code);
      widths.push(width);
      const path = glyphPathOperators(glyph.path, 0, 0, 1, shear);
      const body = path.length ? [...path, fill()].join("\n") : "";
      procs["g" + code] = stream(`${width} 0 ${box.join(" ")} d1\n${body}\n`);
      for (let j = 0; j < 4; j++) {
        bounds[j] = (j < 2 ? Math.min : Math.max)(bounds[j]!, box[j]!);
      }
      // UTF-16BE without a BOM, including the two units of a surrogate pair.
      const units = char.split("").map(c => c.charCodeAt(0).toString(16).padStart(4, "0"));
      labels.push(`<${code}> <${units.join("")}>`);
    }
    encoded += code;
  }
  const map = stream(`/CIDInit /ProcSet findresource begin
12 dict begin
begincmap
/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def
/CMapName /Adobe-Identity-UCS def
/CMapType 2 def
1 begincodespacerange
<00> <FF>
endcodespacerange
${labels.length} beginbfchar
${labels.join("\n")}
endbfchar
endcmap
CMapName currentdict /CMap defineresource pop
end
end`);
  const style = (cells[0]!.bold ? "Bold" : "") + (shear ? "Italic" : "");
  const font = ctx.register(ctx.obj({
    BaseFont: "ShioriOutline-" + (style || "Regular"),
    Type: "Font", Subtype: "Type3", FontBBox: bounds, FontMatrix: [0.001, 0, 0, 0.001, 0, 0],
    Encoding: { Type: "Encoding", Differences: [33, ...Object.keys(procs)] },
    FirstChar: 33, LastChar: 32 + codes.size, Widths: widths,
    CharProcs: procs, Resources: {}, ToUnicode: map,
  }));
  return { name: page.node.newFontDictionary("ShioriOutline", font), encoded };
}

export function drawSearchableOutlines(
  page: PDFPage, font: PathTextFont, line: string, x: number, y: number,
  size: number, color: RGB, italic: boolean,
): boolean {
  // Slant the outline itself. A sheared text matrix makes a reader
  // interpreting its vertical axis as the font size enlarge each re-edit.
  const shear = italic ? SYNTHETIC_ITALIC_SHEAR : 0;
  const cells = outlineCells(font, line, shear);
  if (!cells?.length) return false;
  // Let the next selection cover the final slant. The earlier advances
  // position the following glyphs, including word spaces, so keep them.
  const last = cells.at(-1)!;
  if (shear) last.width = Math.max(last.width, last.box[2]!);
  const operators = [
    pushGraphicsState(), beginText(), setFillingColor(color),
    setCharacterSpacing(0), setWordSpacing(0), setCharacterSqueeze(100), setTextRise(0),
    setTextRenderingMode(TextRenderingMode.Fill),
    setTextMatrix(1, 0, 0, 1, x, y),
  ];
  // Each bfchar block permits 100 mappings. Keep each actual face weight
  // distinct if a fallback supplied only a regular face for a bold edit.
  for (let i = 0; i < cells.length;) {
    let end = i + 1;
    while (end < cells.length && end - i < 100 && cells[end]!.bold === cells[i]!.bold) end++;
    const run = stencilRun(page, cells.slice(i, end), shear);
    operators.push(setFontAndSize(run.name, size), showText(PDFHexString.of(run.encoded)));
    i = end;
  }
  page.pushOperators(...operators, endText(), popGraphicsState());
  return true;
}
