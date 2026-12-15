import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {PDFDict,PDFName,type PDFPage} from 'pdf-lib';
import {fontInputFromDict} from '../../src/pdf/export/fontCoverage/pdfLibAdapter';
import type {Type1Options} from '../../src/pdf/export/fontCoverage/type1Support';
import {address,paragraphGroups} from '../../src/pdf/export/contentText/retypesetSource';
import {pageFormGlyphs} from '../../src/pdf/export/contentText/retypesetForms';
import {gridColumnOwnership,selectedRetypesetSourceGlyphs,selectRetypesetSourceSpans,stackedColumnOwnership,type RetypesetEdit,type RetypesetPushedGlyph} from './retypesetOracle';
import {compareRetypesetFormWalk} from './retypesetFormWalkOracle';
import {identityVColumnOwnership} from './verticalColumnOracle';

/** Recover membership from the immutable source's text frames/scopes and
 * paragraph grouping, rather than authorizing every object in a bounding box.
 * No replacement planning, writer output or exact-tier proofs are used. */
export function retypesetSourceOwnership(page:PDFPage,native:readonly {text:string;origin:readonly number[];box?:readonly number[];fontHash?:string}[],edit:RetypesetEdit,options:Type1Options={}){
 const spans=selectRetypesetSourceSpans(native,edit),first=spans[0]!;
 // A short column is owned whole, its unchanged rows included.
 const whole=selectedRetypesetSourceGlyphs(native,edit);
 const column=stackedColumnOwnership(spans.flatMap(s=>s.glyphs))??(whole&&(gridColumnOwnership(whole,native)??identityVColumnOwnership(page,whole,native)));if(column)return column;
 const streams=compareRetypesetFormWalk(page,page,options).before;
 let prefix=0;const replacement=Array.from(first.text);
 while(prefix<first.glyphs.length&&prefix<replacement.length&&first.glyphs[prefix]!.text===replacement[prefix])prefix++;
 const anchor=first.glyphs[Math.min(prefix,first.glyphs.length-1)]!;
 // A lowered letter can occupy another baseline within the same word.
 // Locate every selected native glyph in the original stream, independently
 // of the writer. A second possible address is not permission to edit both.
 const visible=streams.nodes.flatMap(node=>pageFormGlyphs(node).map(g=>({node,g})));
 const locate=(glyph:typeof anchor)=>{
  const matches=visible.filter(({g})=>Math.hypot(g.x-glyph.origin[0]!,g.y-glyph.origin[1]!)<=.01&&
   (g.text===undefined||g.text.includes(glyph.text)));
  assert.equal(matches.length,1,'retypeset native glyph missing or ambiguous in source');
  return matches[0]!;
 };
 const {node:occurrence,g:at}=locate(anchor);
 const addresses=new Set(spans.flatMap(s=>s.glyphs).map(glyph=>{
  const match=locate(glyph);
  assert(match.node===occurrence,'retypeset native span crosses source occurrences');
  return address(match.g.glyph);
 }));
 const target=occurrence.read.glyphs.find(g=>address(g.glyph)===address(at.glyph))!;
 const {group}=paragraphGroups(occurrence.read.glyphs,occurrence.ops,target);assert(group,'retypeset source paragraph missing');
 const line=group.lines.findIndex(l=>l.glyphs.some(g=>address(g.glyph)===address(target.glyph)));
 // Only the anchor's paragraph grants tail reflow. A selected letter in
 // another band adds its own address, never that entire band's neighbours.
 for(const l of group.lines.slice(line))for(const g of l.glyphs)addresses.add(address(g.glyph));
 return pageFormGlyphs(occurrence,false).filter(g=>addresses.has(address(g.glyph))).map(g=>({
  origin:[g.glyph.coreQuad[0].x,g.glyph.coreQuad[0].y],text:g.text,sourceKey:`${occurrence.key}:${address(g.glyph)}`,
 }));
}

/** Supplement native Unicode/outline checks with the saved character codes,
 * including invisible spaces. Read both saved streams; never trust a producer
 * assertion or object numbers (pdf-lib may renumber them while exporting). */
export function assertRetypesetStreamIdentity(before:PDFPage,after:PDFPage,owned:readonly {origin:readonly number[];sourceKey?:string}[],options:Type1Options={},pushed:readonly RetypesetPushedGlyph[]=[]){
 const walks=compareRetypesetFormWalk(before,after,options);
 const snapshot=(streams:typeof walks.before)=>{
  return streams.nodes.flatMap(node=>{
   assert(node.read.walk.ok,'retypeset stream glyph walk failed');
   if(node.raw)assert(!node.read.walk.unplacedText,'retypeset Form has unmeasurable glyphs');
   const fonts=node.page.node.Resources()?.lookupMaybe(PDFName.of('Font'),PDFDict),hashes=new Map<string,string>();
   for(const {glyph:g}of node.read.glyphs)if(!hashes.has(g.fontName)){
    const font=fonts?.lookupMaybe(PDFName.of(g.fontName),PDFDict);assert(font,'retypeset stream font missing');
    hashes.set(g.fontName,createHash('sha256').update(JSON.stringify(fontInputFromDict(font))).digest('hex'));
   }
   return pageFormGlyphs(node,false).map(({glyph:g})=>({sourceKey:`${node.key}:${address(g)}`,code:g.code,font:hashes.get(g.fontName),quad:g.coreQuad}));
  });
 };
 const original=snapshot(walks.before),actual=snapshot(walks.after),available=new Set(actual);let checked=0;
 for(const g of original){
  if(owned.some(o=>o.sourceKey!==undefined?o.sourceKey===g.sourceKey:Math.hypot(o.origin[0]!-g.quad[0].x,o.origin[1]!-g.quad[0].y)<=.01))continue;
  // Native comparison already proved this source glyph's identity at the
  // claimed destination. Apply only that translation, retaining all quad
  // residuals, font/code evidence and invisible-space multiplicity here.
  const push=pushed.find(p=>Math.hypot(p.origin[0]!-g.quad[0].x,p.origin[1]!-g.quad[0].y)<=.01),delta=push?.deltaY??0,dx=push?.deltaX??0;
  const match=actual.find(a=>available.has(a)&&a.code===g.code&&a.font===g.font&&a.quad.every((p,i)=>Math.hypot(p.x-(g.quad[i]!.x+dx),p.y-(g.quad[i]!.y-delta))<=.01));
  assert(match,'untargeted stream glyph codes/font/position changed');available.delete(match);checked++;
 }
 return checked;
}
