import type {PdfDocument,PdfPageText,PdfEngine} from '../../pdf/engine/types';
import {appPdfEngine} from '../../pdf/engine/appEngine';
import type {ContentTextOverlay,PageModel,TextFlowChain} from '../../pdf/model/types';
import {prepareContentTextPreview} from '../components/contentTextPreview';
const textByBytes=new WeakMap<Uint8Array,Promise<PdfPageText>>();
type ReadOptions=Parameters<PdfEngine['pageText']>[2];
/** Shared reading source for DOM selection/copy and Find. The source editing
 * gesture can explicitly retain original geometry for re-edit/absorption.
 * When the edited page cannot be written (an encrypted source, a writer
 * failure) the reader falls back to the source text, as it did before edits
 * were readable; a cancelled read still rejects. */
export async function readEditedPageText(doc:PdfDocument,page:PageModel,bytes:Uint8Array|null|undefined,overlays:readonly ContentTextOverlay[],flowChains?:readonly TextFlowChain[],options:ReadOptions={}):Promise<PdfPageText>{
 options?.checkAbort?.();
 if(!bytes || !overlays.length)return appPdfEngine.pageText(doc,page.sourceIndex,options);
 let edited:PdfPageText|null;
 try{edited=await readWrittenPageText(doc,page,bytes,overlays,flowChains);}
 catch(error){
  options?.checkAbort?.();
  if(error instanceof Error && error.name==='AbortError')throw error;
  edited=null;
 }
 options?.checkAbort?.();
 return edited ?? appPdfEngine.pageText(doc,page.sourceIndex,options);
}
async function readWrittenPageText(doc:PdfDocument,page:PageModel,bytes:Uint8Array,overlays:readonly ContentTextOverlay[],flowChains?:readonly TextFlowChain[]):Promise<PdfPageText|null>{
 // The same chains the page surface and thumbnails pass, so a linked edit that
 // flowed into its next frame reads as it is drawn (and shares their rebuild).
 const preview=await prepareContentTextPreview(bytes,page,overlays,doc,flowChains?{flowChains}:undefined).build();
 if(!preview.bytes)return null;
 let pending=textByBytes.get(preview.bytes);
 if(!pending){const edited=preview.bytes;pending=(async()=>{const loaded=await appPdfEngine.load(edited,{});try{return await appPdfEngine.pageText(loaded.doc,preview.pageIndex??0);}finally{await appPdfEngine.destroy(loaded.doc);}})().catch(error=>{textByBytes.delete(edited);throw error;});textByBytes.set(edited,pending);}
 return pending;
}
