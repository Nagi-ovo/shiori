import { expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';
import { openPdfium, NATIVE_PDFIUM_LIBRARY } from '../../../../scripts/pdf-inplace/nativePdfium';
import { buildContentTextPreview } from '../../../editor/components/contentTextPreview';
import { inspectRunPage } from '../contentStreamEdit/replaceRunPage';
import { exportPdf } from '../exportPdf';
import { model, overlay } from './fixtures.test-support';
import { advancePt, wordFixture } from './wordFixture.test-support';

// A replacement with a different advance inside a word must carry its own
// advance through the rest of the word; the difference is absorbed at the
// next word boundary so independent text stays put. Ways this fails:
// the retained suffix keeps its old slot (gap after a narrower glyph, overlap
// after a wider one), the next word moves, extraction gains an internal space,
// a growth eats the inter-word gap, a kern inside the word is lost, or the
// export and the editor preview disagree.
const nativeTest = test.skipIf(!existsSync(NATIVE_PDFIUM_LIBRARY));
// Later tiers may load a fallback face; serve it from disk, not a URL.
const options = { mode: 'flatten', inPlaceFallback: { loadFont: async (name: string) =>
  new Uint8Array(await readFile(`node_modules/@docx-editor.dev/fonts/assets/${name}`)) } } as const;
const cover = [{ x: 49, y: 98, w: 120, h: 13 }];
type Case = { name: string; show: string; originalText: string; text: string; expected: number[]; anchored: string };

// Expected origins come from the font's advances, not from the writer.
const cases: Case[] = [
  { name: 'narrower, TJ word gap', show: '[(with) -250 (keep)] TJ', originalText: 'with keep', text: 'fith keep',
    expected: [50, 50 + advancePt('f'), 50 + advancePt('fi'), 50 + advancePt('fit')], anchored: 'keep' },
  { name: 'narrower, literal space', show: '(with keep) Tj', originalText: 'with keep', text: 'fith keep',
    expected: [50, 50 + advancePt('f'), 50 + advancePt('fi'), 50 + advancePt('fit')], anchored: 'keep' },
  { name: 'narrower, authored kern in a split word', show: '[(wi) 20 (th) -250 (keep)] TJ', originalText: 'with keep', text: 'fith keep',
    expected: [50, 50 + advancePt('f'), 50 + advancePt('fi') - .2, 50 + advancePt('fit') - .2], anchored: 'keep' },
  { name: 'narrower, end of line', show: '(keep with) Tj', originalText: 'keep with', text: 'keep fith',
    expected: [0, 1, 2, 3].map(i => 50 + advancePt('keep ') + advancePt('fith'.slice(0, i))), anchored: 'keep' },
  { name: 'narrower, one change split across shows', show: '[(wi) 20 (th) -250 (keep)] TJ', originalText: 'with keep', text: 'fiih keep',
    expected: [50, 50 + advancePt('f'), 50 + advancePt('fi') - .2, 50 + advancePt('fii') - .2], anchored: 'keep' },
  { name: 'narrower, word continues in another font and colour', show: '(wi) Tj /F2 10 Tf 1 0 0 rg (th) Tj [-250 (keep)] TJ',
    originalText: 'with keep', text: 'fith keep',
    expected: [50, 50 + advancePt('f'), 50 + advancePt('fi'), 50 + advancePt('fit')], anchored: 'keep' },
  { name: 'wider, absorbed by a wide word gap', show: '[(with) -800 (keep)] TJ', originalText: 'with keep', text: 'mith keep',
    expected: [50, 50 + advancePt('m'), 50 + advancePt('mi'), 50 + advancePt('mit')], anchored: 'keep' },
  { name: 'wider, end of line with nothing after it', show: '(keep with) Tj', originalText: 'keep with', text: 'keep wmth',
    expected: [0, 1, 2, 3].map(i => 50 + advancePt('keep ') + advancePt('wmth'.slice(0, i))), anchored: 'keep' },
];

for (const { name, show, originalText, text, expected, anchored } of cases) {
  nativeTest(`in-place replacement carries its advance through the word: ${name}`, async () => {
    const source = await wordFixture(`BT /F1 10 Tf 50 100 Td ${show} ET`);
    const result = await exportPdf(source, model([overlay({ originalText, text, coverRects: cover })]), options);
    expect(result.contentTextOutcomes).toEqual([{ overlayId: 'edit', pageIndex: 0, mode: 'in-place', fidelity: 'exact' }]);
    const pdfium = openPdfium(NATIVE_PDFIUM_LIBRARY);
    try {
      const before = pdfium.inspectPage(source, 0, true), after = pdfium.inspectPage(result.bytes, 0, true);
      expect(before.text).toBe(originalText);
      expect(after.text).toBe(text);
      const word = text.split(' ').find(w => w !== anchored)!;
      const start = text.indexOf(word);
      const ink = after.glyphs.filter(g => g.text !== ' ');
      const wordGlyphs = ink.slice(text.slice(0, start).replace(/ /gu, '').length).slice(0, word.length);
      expect(wordGlyphs.map(g => g.text).join('')).toBe(word);
      wordGlyphs.forEach((g, i) => expect(g.origin[0]).toBeCloseTo(expected[i]!, 2));
      const keep = (page: typeof before) => {
        const glyphs = page.glyphs.filter(g => g.text !== ' ');
        return (start ? glyphs.slice(0, 4) : glyphs.slice(-4)).map(g => [g.text, g.origin]);
      };
      expect(keep(after)).toEqual(keep(before));
    } finally {
      pdfium.close();
    }
  });
}

nativeTest('a wider replacement the next word gap cannot absorb is not written in place', async () => {
  const source = await wordFixture('BT /F1 10 Tf 50 100 Td [(with) -250 (keep)] TJ ET');
  const result = await exportPdf(source, model([overlay({ originalText: 'with keep', text: 'wmth keep', coverRects: cover })]), options);
  expect(result.contentTextOutcomes?.[0]?.mode).not.toBe('in-place');
});

nativeTest('a width change whose word continues past the selection is not written in place', async () => {
  // The selection owns "wit"; the word's "hkeep" lies outside it.
  const source = await wordFixture('BT /F1 10 Tf 50 100 Td (withkeep) Tj ET');
  const edit = overlay({ originalText: 'wit', text: 'fit', coverRects: [{ x: 49, y: 98, w: advancePt('wit') + 2.5, h: 13 }] });
  const result = await exportPdf(source, model([edit]), options);
  expect(result.contentTextOutcomes?.[0]?.mode).not.toBe('in-place');
  expect(JSON.stringify(result.contentTextOutcomes)).toContain('word continues past the owned text');
});

test('the editor preview writes the same in-place stream as export', async () => {
  const source = await wordFixture('BT /F1 10 Tf 50 100 Td [(with) -250 (keep)] TJ ET');
  const edit = overlay({ originalText: 'with keep', text: 'fith keep', coverRects: cover });
  const exported = await exportPdf(source, model([edit]), options);
  const preview = await buildContentTextPreview(source, model([]).pages[0]!, [edit]);
  expect(preview.outcomes).toEqual([{ overlayId: 'edit', pageIndex: 0, mode: 'in-place', fidelity: 'exact' }]);
  const stream = async (bytes: Uint8Array) => {
    const content = inspectRunPage((await PDFDocument.load(bytes)).getPage(0));
    if (!content.ok) throw Error(content.reason);
    return new TextDecoder().decode(content.bytes);
  };
  expect(await stream(preview.bytes!)).toBe(await stream(exported.bytes));
});
