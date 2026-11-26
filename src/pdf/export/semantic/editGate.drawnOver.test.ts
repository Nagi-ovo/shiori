// Edits the semantic gate refuses on untagged replacement-text spans are
// drawn over the source by the export fallback, never written in place.
import { expect, test } from 'bun:test';
import { exportPdf } from '../exportPdf';
import { fixture, model, overlay } from '../contentText/fixtures.test-support';
import { NATIVE_PDFIUM_LIBRARY, openPdfium } from '../../../../scripts/pdf-inplace/nativePdfium';

const row = (id: string, originalText: string, text: string, x: number, y: number) => {
  const rect = { x: x - .01, y: y - 2, w: originalText.length * 6 + .02, h: 13 };
  return overlay({ id, originalText, text, rect, coverRects: [rect] });
};
const show = (text: string, y: number) => `BT /F1 10 Tf 50 ${y} Td (${text}) Tj ET`;
/** Page text as PDFium extracts it, whitespace removed. */
function pageText(bytes: Uint8Array) {
  const native = openPdfium(NATIVE_PDFIUM_LIBRARY);
  try { return native.inspectPage(bytes, 0).text.replace(/\s/gu, ''); } finally { native.close(); }
}

test('refuses partial untagged replacement text even if a retypeset would strip it', async () => {
  const input = await fixture(`/Span << /ActualText (Readable label) >> BDC ${show('ABCDE', 100)} EMC`);
  const source = await input.doc.save();
  const out = await exportPdf(source, model([row('partial', 'BCD', 'ZZ', 56, 100)]));
  expect(out.contentTextOutcomes).toMatchObject([{ mode: 'unsupported', reason: 'semantic-dependency' }]);
  expect(out.semanticChanges).toMatchObject([{ action: 'refused', reason: 'semantic-replacement-text' }]);
  // No retypeset stripped the label: the fallback drew the edit over the run.
  expect(out.contentTextOutcomes?.[0]?.fallback).toBeDefined();
  expect(pageText(out.bytes)).toContain('ZZ');
});

test('an encrypted refusal is drawn over, re-encrypted, and reports source dependencies', async () => {
  const input = await fixture(`/Span << /E (Expanded label) >> BDC ${show('ABCDE', 100)} EMC`);
  const plain = await input.doc.save();
  const cipher = Uint8Array.of(1, 2, 3), encrypted: Uint8Array[] = [];
  const result = await exportPdf(cipher, model([row('partial', 'BCD', 'ZZZ', 56, 100)]), {
    acceptance: 'strict',
    sourceEncryption: {
      security: null,
      plaintext: async () => plain,
      encrypt: async bytes => { encrypted.push(bytes); return Uint8Array.of(9, 9); },
    },
  });
  // The refused edit is drawn over the plaintext, which goes back through
  // the source's own encryption rather than out in the clear.
  expect(result.bytes).toEqual(Uint8Array.of(9, 9));
  expect(encrypted).toHaveLength(1);
  expect(pageText(encrypted[0]!)).toContain('ZZZ');
  expect(result.contentTextOutcomes?.[0]).toMatchObject({ mode: 'unsupported', reason: 'semantic-dependency', fallback: {} });
  expect(result.acceptance.status).toBe('refused');
  expect(result.semanticChanges).toMatchObject([{
    overlayId: 'partial', action: 'refused', reason: 'semantic-replacement-text',
    dependency: { kind: 'expansion', text: 'Expanded label', pageIndex: 0 },
  }]);
});
