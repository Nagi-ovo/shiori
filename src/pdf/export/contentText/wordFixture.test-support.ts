import { PDFDocument, PDFName } from 'pdf-lib';
import { nums, tinyType1, widthChar } from '../fontCoverage/fixtures/type1';

/** Proportional advances (thousandths of an em) of an embedded Type 1 font
 * with real outlines, so PDFium places and extracts every glyph natively. */
export const WORD_WIDTHS: Readonly<Record<string, number>> = {
  space: 250, e: 444, f: 333, h: 500, i: 278, k: 500, m: 833, p: 500, t: 278, w: 722,
};
const NAMES: Readonly<Record<string, string>> = { ' ': 'space' };
const box = (width: number) => Uint8Array.from([
  ...nums(0, width), 13, ...nums(20, 0), 21, ...nums(width - 40, 0), 5, ...nums(0, 500), 5, ...nums(40 - width, 0), 5, 9, 14,
]);

/** One page, `/F1` (and `/F2`, a second font object with the same program)
 * = the font above under StandardEncoding, the given stream. */
export async function wordFixture(stream: string) {
  const doc = await PDFDocument.create(), ctx = doc.context, page = doc.addPage([300, 200]);
  const glyphs: Record<string, Uint8Array> = { '.notdef': widthChar(0) };
  for (const [name, width] of Object.entries(WORD_WIDTHS)) glyphs[name] = name === 'space' ? widthChar(width) : box(width);
  const program = tinyType1({ glyphs, fontBBox: [0, 0, 1000, 700] });
  const descriptor = ctx.register(ctx.obj({ Type: 'FontDescriptor', FontName: 'Tiny', Flags: 32, FontBBox: [0, 0, 1000, 700],
    Ascent: 700, Descent: -200, CapHeight: 700, ItalicAngle: 0, StemV: 80,
    FontFile: ctx.register(ctx.flateStream(program.program,
      { Length1: program.length1, Length2: program.length2, Length3: program.length3 })) }));
  const widths = Array.from({ length: 'w'.charCodeAt(0) - 31 }, (_, i) => {
    const ch = String.fromCharCode(32 + i);
    return WORD_WIDTHS[NAMES[ch] ?? ch] ?? 0;
  });
  const font = () => ctx.register(ctx.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Tiny', FirstChar: 32, LastChar: 119,
    Widths: widths, FontDescriptor: descriptor,
    ToUnicode: ctx.register(ctx.flateStream('1 beginbfrange <20> <7e> <0020> endbfrange')) }));
  page.node.set(PDFName.of('Resources'), ctx.obj({ Font: { F1: font(), F2: font() } }));
  page.node.set(PDFName.of('Contents'), ctx.register(ctx.flateStream(stream)));
  return doc.save();
}

/** Advance of `text` at 10 pt in this font, in points. */
export const advancePt = (text: string) =>
  Array.from(text).reduce((sum, ch) => sum + WORD_WIDTHS[NAMES[ch] ?? ch]! / 100, 0);
