import { expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';
import { inspectRunPage, resolveRunFonts } from '../contentStreamEdit/replaceRunPage';
import { exportPdf } from '../exportPdf';
import { model, overlay } from './fixtures.test-support';
import { planStreamReflow } from './reflowAuto';
import { compileReflowPlan } from './reflowCompile';
import { readSlots } from './reflowSlots.test-support';
import { wordFixture } from './wordFixture.test-support';

const loadFont = (name: string) => readFile(`node_modules/@docx-editor.dev/fonts/assets/${name}`);

async function scene(word: string, count: number, marked: boolean) {
  const suffix = Array(count).fill('keep').join(' ');
  const line = `BT /F1 10 Tf 50 100 Td (w) Tj 1 0 0 rg (ith ) Tj 0 0 1 rg (${suffix}) Tj ET`;
  const source = await wordFixture(marked ? `/P <</MCID 7>> BDC ${line} EMC` : line);
  const edit = overlay({
    originalText: 'with ' + suffix, text: word + ' ' + suffix,
    coverRects: [{ x: 49, y: 98, w: 207, h: 13 }],
  });
  return { source, edit, suffix };
}

async function content(bytes: Uint8Array) {
  const page = (await PDFDocument.load(bytes)).getPage(0);
  const stream = inspectRunPage(page);
  if (!stream.ok) throw Error(stream.reason);
  return { page, bytes: stream.bytes, shows: readSlots(stream.bytes).shows };
}

// A longer line gives the writer enough word spaces to pay for a wider
// letter or an insertion. All source shows deliberately share a single
// font and marked-content scope, with three different fill colors.
for (const [word, count, marked] of [
  ['mith', 3, false], ['weth', 3, true], ['withi', 6, true],
] as const) {
  test(`tightening spaces for “${word}” keeps the source paint on every letter`, async () => {
    const { source, edit, suffix } = await scene(word, count, marked);
    const { shows: before } = await content(source);
    const saved = await exportPdf(source, model([edit]), { mode: 'flatten', inPlaceFallback: { loadFont } });
    const { shows: after } = await content(saved.bytes);
    const cells = after.flatMap(s => s.codes.map(code => ({
      text: String.fromCharCode(code), fill: s.fill, mcids: s.mcids,
    })));
    const expected = [word[0]!, word.slice(1) + ' ', suffix];
    expect(new Set(before.map(s => s.fill)).size).toBe(3);
    expect(cells.map(c => c.text).join('')).toBe(edit.text);
    expect(cells).toEqual(expected.flatMap((run, i) => [...run].map(text => ({
      text, fill: before[i]!.fill, mcids: marked ? [7] : [],
    }))));
    expect(saved.contentTextOutcomes?.[0]).toMatchObject({
      mode: 'in-place', fidelity: 'exact', reflow: { strategy: 'spacing-only' },
    });
  });
}

test('the compiler refuses to move red and blue text under the black paint in the same MCID', async () => {
  const { source, edit } = await scene('mith', 3, true);
  const { page, bytes, shows } = await content(source);
  const fonts = resolveRunFonts(page);
  const plan = planStreamReflow(page, bytes, fonts, edit);
  if (!plan?.reflow) throw Error('missing measured reflow');
  const reflow = {
    ...plan.reflow,
    clusters: plan.reflow.clusters.map(t => t.source ? t : { ...t, homeOp: shows[0]!.op }),
  };
  expect(compileReflowPlan(bytes, fonts, { ...plan, reflow })).toMatchObject({ ok: false, bytes });
});
