import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { importFileAnnotations } from '../../import/annotations';
import type { DocumentModel, Overlay } from '../../model/types';
import { fixture } from '../contentText/fixtures.test-support';
import { exportPdf } from '../exportPdf';
import { createSemanticInspector } from './inspection';

const name = PDFName.of;
const pages: DocumentModel['pages'] = [{ id: 'p', sourceIndex: 0, widthPt: 300, heightPt: 200, rotation: 0 }];

// A P element owning marked text (MCID 0) and an imported Highlight (OBJR).
async function taggedHighlight() {
  const { doc, page } = await fixture('/P << /MCID 0 >> BDC BT /F1 10 Tf 50 100 Td (ABCDE) Tj ET EMC');
  const ctx = doc.context;
  const rootRef = ctx.nextRef(), ownerRef = ctx.nextRef();
  const annotation = ctx.register(ctx.obj({
    Type: 'Annot', Subtype: 'Highlight', P: page.ref, StructParent: 10, Rect: [50, 100, 80, 110],
    QuadPoints: [50, 110, 80, 110, 50, 100, 80, 100], C: [1, 1, 0], Contents: PDFString.of('Tagged note'),
  }));
  page.node.addAnnot(annotation);
  page.node.set(name('StructParents'), ctx.obj(2));
  const objr = ctx.register(ctx.obj({ Type: 'OBJR', Obj: annotation }));
  ctx.assign(ownerRef, ctx.obj({ Type: 'StructElem', S: 'P', P: rootRef, Pg: page.ref, K: [0, objr] }));
  ctx.assign(rootRef, ctx.obj({ Type: 'StructTreeRoot', K: ownerRef, ParentTree: { Nums: [2, [ownerRef], 10, ownerRef] } }));
  doc.catalog.set(name('StructTreeRoot'), rootRef);
  doc.catalog.set(name('MarkInfo'), ctx.obj({ Marked: true }));
  const source = await doc.save({ useObjectStreams: false });
  const imported = await importFileAnnotations(pages, source);
  expect(imported.map(o => o.type)).toEqual(['highlight']);
  return { source, highlight: imported[0]! };
}

function qpdfCheck(bytes: Uint8Array) {
  const file = join(mkdtempSync(join(tmpdir(), 'shiori-release-')), 'out.pdf');
  writeFileSync(file, bytes);
  const run = spawnSync('qpdf', ['--check', file], { encoding: 'utf8' });
  if (run.error) return; // qpdf is optional on CI hosts.
  expect(run.stderr).toBe('');
  expect(run.status).toBe(0);
}

// The annotation and every trace of it in the structure are gone; the marked
// text keeps its owner and ParentTree slot.
async function expectReleased(bytes: Uint8Array) {
  qpdfCheck(bytes);
  const doc = await PDFDocument.load(bytes);
  expect(doc.getPage(0).node.Annots()?.size() ?? 0).toBe(0);
  for (const [, object] of doc.context.enumerateIndirectObjects()) if (object instanceof PDFDict) {
    expect(object.get(name('Type'))).not.toBe(name('Annot'));
    expect(object.get(name('Type'))).not.toBe(name('OBJR'));
    expect(object.has(name('StructParent'))).toBe(false);
  }
  const { structure } = createSemanticInspector(doc);
  expect(structure.issues).toEqual([]);
  expect(structure.items.map(item => [item.type, item.mcid])).toEqual([['content', 0]]);
  expect([...structure.numberTree.values.keys()]).toEqual([2]);
  const owner = doc.context.lookup(structure.numberTree.values.get(2), PDFArray).lookup(0, PDFDict);
  expect(owner.get(name('S'))).toBe(name('P'));
  return doc;
}

async function expectLive(bytes: Uint8Array) {
  qpdfCheck(bytes);
  const doc = await PDFDocument.load(bytes);
  const owner = doc.catalog.lookup(name('StructTreeRoot'), PDFDict).lookup(name('K'), PDFDict);
  const objr = owner.lookup(name('K'), PDFArray).lookup(1, PDFDict);
  expect(doc.getPage(0).node.Annots()!.asArray()).toEqual([objr.get(name('Obj'))!]);
  expect(doc.context.lookup(objr.get(name('Obj')), PDFDict).get(name('StructParent'))?.toString()).toBe('10');
}

test('a deleted structure-referenced annotation leaves the export and its OBJR', async () => {
  const { source } = await taggedHighlight();
  const result = await exportPdf(source, { pages, overlays: [] });
  expect(result.bytes).not.toEqual(source);
  expect(result.acceptance.status).toBe('accepted');
  await expectReleased(result.bytes);
});

test('a kept structure-referenced annotation stays live in its OBJR', async () => {
  const { source, highlight } = await taggedHighlight();
  await expectLive((await exportPdf(source, { pages, overlays: [highlight] })).bytes);
  const edited: Overlay = { ...highlight, comment: 'Edited', localActivityAt: Date.now() };
  await expectLive((await exportPdf(source, { pages, overlays: [edited] })).bytes);
});

test('flatten burns structure-referenced annotations in and removes them as annotations', async () => {
  const { source, highlight } = await taggedHighlight();
  const bare = await exportPdf(source, { pages, overlays: [] }, { mode: 'flatten' });
  await expectReleased(bare.bytes);
  for (const overlay of [highlight, { ...highlight, comment: 'Edited', localActivityAt: Date.now() }]) {
    const flat = await exportPdf(source, { pages, overlays: [overlay] }, { mode: 'flatten' });
    expect(flat.acceptance.status).toBe('accepted');
    await expectReleased(flat.bytes);
    // The highlight is drawn into the page instead.
    expect(flat.bytes).not.toEqual(bare.bytes);
  }
});
