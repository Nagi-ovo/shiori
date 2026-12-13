import {expect,test} from 'bun:test';
import {existsSync,readFileSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import fontkit from '@pdf-lib/fontkit';
import {PDFDocument,PDFName} from 'pdf-lib';
import {openPdfium,NATIVE_PDFIUM_LIBRARY} from '../../../../scripts/pdf-inplace/nativePdfium';
import {exportPdf} from '../exportPdf';
import {overlay} from './fixtures.test-support';
import {applyRetypesets} from './retypeset';
import type {ContentTextOutcome} from './outcomes';

// Failure list (GSA Section 508 reports, 2026-11 corpus):
// 1. A heading set with tightening TJ kerning (Word/PowerPoint output) is
//    narrower than its glyphs' own advances; a same-width edit re-laid out at
//    natural advances overflowed that measure and wrapped.
// 2. The wrapped row landed on the text object below, the push was blocked by
//    that wider row, and the writer installed the edit anyway, painting the
//    heading over the subtitle.
//    (The table block below reaches the page foot, so no push is possible.)
// 3. Contact the source line already had must not refuse an edit: a wrap
//    onto the panel fill the heading itself sits on paints on its background,
//    not over other content.
const size=24,x0=40,y0=220,subtitleY=196,kern=60;
const heading='Program Maturity',subtitle='Self-Reported Results for all agencies';
const loadFont=(name:string)=>readFile(name.startsWith('Noto')?`src/assets/fonts/${name}`:`node_modules/@docx-editor.dev/fonts/assets/${name}`);
const nativeTest=test.skipIf(!existsSync(NATIVE_PDFIUM_LIBRARY));

async function fixture(scene:'table'|'panel'){
 const doc=await PDFDocument.create();doc.registerFontkit(fontkit);
 const font=await doc.embedFont(readFileSync('node_modules/@docx-editor.dev/fonts/assets/LiberationSans-Regular.ttf'),{subset:false});
 const page=doc.addPage([400,300]),e=(t:string)=>font.encodeText(t).toString();
 const kerned=`[${[...heading].map(e).join(` ${kern} `)}] TJ`;
 page.node.set(PDFName.of('Resources'),doc.context.obj({Font:{F1:font.ref}}));
 page.node.set(PDFName.of('Contents'),doc.context.register(doc.context.flateStream([
  // A tinted panel behind the heading and everything below it.
  ...scene==='panel'?[`0.95 g 20 30 360 230 re f 0 g`]:[],
  `BT /F1 ${size} Tf 1 0 0 1 ${x0} ${y0} Tm ${kerned} ET`,
  ...scene==='table'?[
   `BT /F1 18 Tf 1 0 0 1 ${x0} ${subtitleY} Tm ${e(subtitle)} Tj ET`,
   // A table block reaching the page foot: nothing below the heading can move.
   `0.9 g ${x0-4} 36 330 140 re f 0 g`,
   `BT /F1 10 Tf 1 0 0 1 ${x0} 160 Tm ${e('Reporting results for the CFO Act agencies')} Tj ET`,
  ]:[],
 ].join('\n'))));
 return doc.save();
}

async function exportEdit(text:string,scene:'table'|'panel'='table',route:'export'|'retypeset'='export'){
 const source=await fixture(scene);
 const native=existsSync(NATIVE_PDFIUM_LIBRARY)?openPdfium(NATIVE_PDFIUM_LIBRARY):undefined;
 // Kerned extent: 15 gaps tightened by kern/1000 em each.
 const width=[...heading].length*size*.6-(heading.length-1)*size*kern/1000;
 const rect={x:x0-.5,y:y0-6,w:width+1,h:size+2};
 const edit=overlay({fontFamily:'sans',fontSize:size,originalText:heading,text,rect,coverRects:[rect],sourceBaselinesPt:[y0]});
 const model={pages:[{id:'p',sourceIndex:0,widthPt:400,heightPt:300,rotation:0 as const}],overlays:[edit]};
 try{
  // A width-neutral swap can stay in place. Exercise the paragraph
  // writer explicitly as well, with the identical kerned source and edit.
  if(route==='retypeset'){
   const doc=await PDFDocument.load(source);
   const outcomes=new Map<string,ContentTextOutcome>();
   await applyRetypesets(doc.getPage(0),[edit],outcomes,new Set(),{loadFont});
   const glyphs=native?.inspectPage(await doc.save(),0,true).glyphs;
   return {outcome:outcomes.get(edit.id),glyphs};
  }
  const saved=await exportPdf(source,model,{mode:'flatten',inPlaceFallback:{loadFont}});
  const glyphs=native?.inspectPage(saved.bytes,0,true).glyphs;
  return {outcome:saved.contentTextOutcomes?.[0],glyphs};
 }finally{native?.close();}
}
type Glyph=NonNullable<Awaited<ReturnType<typeof exportEdit>>['glyphs']>[number];
const meets=(a:Glyph,b:Glyph)=>a.inkBox[0]<b.inkBox[2]&&b.inkBox[0]<a.inkBox[2]&&a.inkBox[1]<b.inkBox[3]&&b.inkBox[1]<a.inkBox[3];

test('a same-width edit to a kerned heading stays on its line when retypeset',async()=>{
 const {outcome}=await exportEdit('rPogram Maturity','table','retypeset');
 expect(outcome?.mode).toBe('retypeset');
 expect(outcome?.retypeset).toMatchObject({lineCount:1,overflowInkOverlap:false});
});

test('a width-neutral heading swap preserves the original kerned line in place',async()=>{
 const {outcome}=await exportEdit('rPogram Maturity');
 expect(outcome).toMatchObject({mode:'in-place',fidelity:'exact'});
});

for(const route of ['export','retypeset'] as const)
nativeTest(`the same-width heading edit paints nothing over the subtitle (${route})`,async()=>{
 const {glyphs}=await exportEdit('rPogram Maturity','table',route);
 const title=glyphs!.filter(g=>Math.abs(g.fontSize-size)<.1&&g.text.trim()),below=glyphs!.filter(g=>Math.abs(g.fontSize-18)<.1&&g.text.trim());
 expect(title.map(g=>g.text).join('')).toBe('rPogramMaturity');
 expect(below.map(g=>g.text).join('')).toBe(subtitle.replaceAll(' ',''));
 expect(new Set(title.map(g=>Math.round(g.origin[1]*100)/100))).toEqual(new Set([y0]));
 expect(title.filter(t=>below.some(b=>meets(t,b))).map(g=>g.text)).toEqual([]);
});

test('a wrapped heading that would land on the subtitle is refused, not installed over it',async()=>{
 const {outcome}=await exportEdit('Program Maturity as noted');
 if(outcome?.mode==='retypeset')expect(outcome.retypeset).toMatchObject({overflowInkOverlap:false});
 else expect(outcome).toMatchObject({mode:'unsupported',reason:'overflow'});
});

test('a heading that wraps onto the panel it already sits on is still retypeset',async()=>{
 const {outcome}=await exportEdit('Program Maturity as noted','panel');
 expect(outcome?.mode).toBe('retypeset');
 expect(outcome?.retypeset?.lineCount).toBeGreaterThan(1);
});
