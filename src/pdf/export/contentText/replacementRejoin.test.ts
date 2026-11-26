import { expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { PDFDict, PDFName } from 'pdf-lib';
import { inspectRunPage, resolveRunFonts } from '../contentStreamEdit/replaceRunPage';
import { walkTextPlacements } from '../contentStreamEdit/textState';
import { tokenizeContentStream } from '../contentStreamEdit/tokenizer';
import { applyContentTextEdits } from './apply';
import { overlay } from './fixtures.test-support';
import { spacingPage } from './reflowApply.test-support';

// The word rejoin is one mechanism for every font kind the in-place tier
// accepts; the native test covers embedded Type 1. Here: simple TrueType and
// a two-byte CID TrueType font. Widths at 10 pt: S 10, a 5.02, n 5.02, rest 5.
type Page = Awaited<ReturnType<typeof spacingPage>>['page'];
function placed(page: Page) {
  const source = inspectRunPage(page); if (!source.ok) throw Error(source.reason);
  const fonts = resolveRunFonts(page);
  const walk = walkTextPlacements(tokenizeContentStream(source.bytes), { resolveFont: name => {
    const f = fonts.find(f => f.resourceName === name);
    return f ? { ...f, ok: true, appliesWordSpacing: f.bytesPerCode === 1 } : null;
  } });
  if (!walk.ok) throw Error(walk.reason);
  return walk.glyphs.map(g => [fonts[0]!.unicodeByCode.get(g.code), +g.coreQuad[0].x.toFixed(3)]);
}
async function cidPage(content: string) {
  const f = await spacingPage(), ctx = f.doc.context;
  const fonts = f.page.node.Resources()!.lookup(PDFName.of('Font'), PDFDict), font = fonts.lookup(PDFName.of('F1'), PDFDict);
  const map = new Uint8Array(256 * 2); for (const [code, gid] of [[83, 1], [97, 2], [110, 3], [105, 6], [32, 0]]) map[code! * 2 + 1] = gid!;
  const cid = ctx.register(ctx.obj({ Type: 'Font', Subtype: 'CIDFontType2', BaseFont: 'Tiny', CIDSystemInfo: { Registry: 'Adobe', Ordering: 'Identity', Supplement: 0 },
    DW: 500, W: [83, [1000], 97, [502], 110, [502]], CIDToGIDMap: ctx.register(ctx.flateStream(map)), FontDescriptor: font.get(PDFName.of('FontDescriptor')) }));
  fonts.set(PDFName.of('F1'), ctx.register(ctx.obj({ Type: 'Font', Subtype: 'Type0', BaseFont: 'Tiny', Encoding: 'Identity-H', DescendantFonts: [cid],
    ToUnicode: ctx.register(ctx.flateStream('1 beginbfrange <0020> <007e> <0020> endbfrange')) })));
  f.page.node.set(PDFName.of('Contents'), ctx.register(ctx.flateStream(content)));
  return f;
}
const hex2 = (s: string) => `<${Array.from(s, c => c.charCodeAt(0).toString(16).padStart(4, '0')).join('')}>`;
const kinds = [
  ['TrueType', (word: string, gap: number) => spacingPage(`BT /F1 10 Tf 1 0 0 1 50 100 Tm [(${word}) ${gap} (nn)] TJ ET`)],
  ['CID TrueType', (word: string, gap: number) => cidPage(`BT /F1 10 Tf 1 0 0 1 50 100 Tm [${hex2(word)} ${gap} ${hex2('nn')}] TJ ET`)],
] as const;
const edit = (originalText: string, text: string) => overlay({ originalText, text, coverRects: [{ x: 49, y: 98, w: 60, h: 13 }] });

for (const [kind, page] of kinds) {
  test(`${kind}: a narrower replacement closes up its word and keeps the next word`, async () => {
    const f = await page('Sni', -500);
    const r = await applyContentTextEdits(f.page, [edit('Sni nn', 'ani nn')], { stage5Reflow: true });
    expect(r.outcomes[0]).toMatchObject({ mode: 'in-place', fidelity: 'exact' });
    expect(placed(f.page)).toEqual([['a', 50], ['n', 55.02], ['i', 60.04], ['n', 75.02], ['n', 80.04]]);
  });
  test(`${kind}: a wider replacement moves its word into a wide gap and keeps the next word`, async () => {
    const f = await page('ani', -1000);
    const r = await applyContentTextEdits(f.page, [edit('ani nn', 'Sni nn')], { stage5Reflow: true });
    expect(r.outcomes[0]).toMatchObject({ mode: 'in-place', fidelity: 'exact' });
    expect(placed(f.page)).toEqual([['S', 50], ['n', 60], ['i', 65.02], ['n', 75.04], ['n', 80.06]]);
  });
  test(`${kind}: a wider replacement that would close the word gap is not written in place`, async () => {
    const f = await page('ani', -500);
    const r = await applyContentTextEdits(f.page, [edit('ani nn', 'Sni nn')], { stage5Reflow: false,
      loadFont: async name => new Uint8Array(await readFile(`node_modules/@docx-editor.dev/fonts/assets/${name}`)) });
    expect(r.outcomes[0]?.mode).not.toBe('in-place');
  });
}
