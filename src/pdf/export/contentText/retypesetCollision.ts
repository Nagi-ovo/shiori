import type {PdfRect} from '../../model/types';
import {contains,intersectRect,subtractRectangles} from './regionProof/geometry';
import {bounds} from './retypesetInk';
import {address} from './retypesetSource';
import type {planRetypeset} from './retypesetPlan';

/** A meeting between output ink and stationary ink the push left in place:
 * the other ink's paint operator (-1 for another edit's output) and whether
 * it is a source glyph. */
export type RetypesetContact={ink:PdfRect;other:PdfRect;op:number;text:boolean};
type Ink={box:PdfRect;known:boolean};
const SLIVER_PT=.5;

/** Whether the output paints on stationary ink where the replaced source
 * lines did not already: a wrapped row landing on the text below, a longer
 * line running into a neighbour. Two contacts are not new:
 * - contact a replaced line already had (glyph boxes declared larger than
 *   their outlines, a superscript touching the line), while the output keeps
 *   to that line's ink envelope;
 * - a background: paint, an image or a Form drawn before the edited text
 *   under every replaced line, which the text was already set on.
 * Envelopes are box-level, so a new sliver thinner than SLIVER_PT (an accent
 * rising past the old line, a declared box a hair wider) is not a collision;
 * a wrapped row or a run-in neighbour overlaps by whole points. A hairline
 * rule is thinner than that itself: crossing its whole width still counts. */
export function retypesetNewContact(contacts:readonly RetypesetContact[],replacedLines:readonly PdfRect[],firstShow:number){
 return contacts.some(({ink,other,op,text})=>{
  if(!text&&op>=0&&op<firstShow&&replacedLines.length&&replacedLines.every(l=>contains(other,l)))return false;
  const meet=intersectRect(ink,other);if(!meet)return false;
  const visible=(span:number,whole:number)=>span>Math.min(SLIVER_PT,whole-1e-6);
  // Ink outside the old lines (a wrapped row) makes any contact new, even with
  // something the old line's box touched: a rule under a heading strikes
  // through the row that wraps onto it.
  if(subtractRectangles(ink,replacedLines).some(r=>visible(r.w,ink.w)&&visible(r.h,ink.h)))return true;
  const had=replacedLines.flatMap(r=>intersectRect(r,other)??[]);
  return subtractRectangles(meet,had).some(r=>visible(r.w,other.w)&&visible(r.h,other.h));
 });
}

/** Per edited paragraph: the ink envelope of each replaced source line, from
 * the known ink of its removed glyphs, judges that paragraph's contacts. */
export function retypesetCollisions(plans:readonly ReturnType<typeof planRetypeset>[],pushes:readonly {contacts:RetypesetContact[]}[],sourceInk:ReadonlyMap<string,Ink>){
 return plans.map((p,i)=>{
  const removed=new Set(p.tail.map(g=>address(g.glyph)));
  const lines=p.group.lines.flatMap(l=>{
   const boxes=l.glyphs.flatMap(g=>{const s=removed.has(address(g.glyph))?sourceInk.get(address(g.glyph)):undefined;return s?.known?[s.box]:[];});
   return boxes.length?[bounds(boxes.flatMap(b=>[{x:b.x,y:b.y},{x:b.x+b.w,y:b.y+b.h}]))]:[];
  });
  return retypesetNewContact(pushes[i]!.contacts,lines,Math.min(...p.tail.map(g=>g.glyph.opIndex)));
 });
}
