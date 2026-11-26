import '../../test/buildGlobals';
import {expect,test} from 'bun:test';
import {readEditedPageText} from './editedPageText';
import {withFakePdfEngine,fakePdfDocument} from '../../test/fakePdfEngine';
import {fixture,overlay,model} from '../../pdf/export/contentText/fixtures.test-support';
import {PDFDocument} from 'pdf-lib';
import {readFileSync} from 'node:fs';
import {buildFlow,linkedFlowStory} from '../../pdf/export/contentText/flow/linkedFlow.test-support';
import type {ContentTextOverlay} from '../../pdf/model/types';
import {inspectRunPage} from '../../pdf/export/contentStreamEdit/replaceRunPage';
const original=fakePdfDocument(),derived=fakePdfDocument();let loadedText='';
const pageText=(str:string)=>({content:{items:[{str,dir:'ltr' as const,transform:[1,0,0,10,50,100],width:30,height:10,fontName:'f',hasEOL:false}],styles:{f:{fontFamily:'sans-serif',ascent:.8,descent:-.2,vertical:false}},lang:null},glyphs:null,fontNames:new Map(),faceFamilies:new Map()});
withFakePdfEngine({load:async bytes=>{const pdf=await PDFDocument.load(bytes),content=inspectRunPage(pdf.getPage(0));loadedText=content.ok?new TextDecoder().decode(content.bytes):'';return{doc:derived,bytes};},pageText:async doc=>pageText(doc===derived?'AXCDE':'ABCDE'),destroy:async()=>{}});
test('selection/copy/find readers obtain edited PDFium text rather than the original source',async()=>{
 const{doc}=await fixture();const source=await doc.save();const result=await readEditedPageText(original,model([]).pages[0]!,source,[overlay()]);
 expect(result.content.items[0]).toMatchObject({str:'AXCDE'});expect(loadedText).toContain('58');
});
test('a linked edit that flowed into its next frame is read as written, as the page and thumbnail show it',async()=>{
 const f=await buildFlow(linkedFlowStory,readFileSync),edit=f.model.overlays[0] as ContentTextOverlay;
 const result=await readEditedPageText(original,f.model.pages[0]!,f.bytes,[edit],f.model.flowChains);
 expect(result.content.items[0]).toMatchObject({str:'AXCDE'});
});
const encrypted=new Uint8Array(readFileSync(new URL('../../../crates/shiori-core/tests/fixtures/encrypted/aes-128.pdf',import.meta.url)));
const letter={id:'p',sourceIndex:0,widthPt:612,heightPt:792,rotation:0 as const};
test('an encrypted source with a text correction still yields page text for selection/copy and Find',async()=>{
 const result=await readEditedPageText(original,letter,encrypted,[overlay()],undefined,{textOnly:true});
 expect(result.content.items[0]).toMatchObject({str:'ABCDE'});
});
test('cancelling a read whose edited preview is unavailable still rejects instead of falling back',async()=>{
 let cancelled=false;
 const read=readEditedPageText(original,letter,encrypted,[overlay({id:'other'})],undefined,{checkAbort:()=>{if(cancelled)throw Error('cancelled');}});
 cancelled=true;
 await expect(read).rejects.toThrow('cancelled');
});
