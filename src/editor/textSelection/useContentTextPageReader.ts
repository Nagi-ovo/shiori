import {useCallback,useMemo,useState} from 'react';
import type {PdfDocument,PdfEngine} from '../../pdf/engine/types';
import type {ContentTextOverlay,PageModel,TextFlowChain} from '../../pdf/model/types';
import {useEditorStore} from '../store/store';
import {readEditedPageText} from './editedPageText';
/** The page's text reader. Its identity rebuilds the DOM text layer (and drops
 * the reader's selection), so it changes only when this page's content edits
 * do, not on every overlay change elsewhere in the document. */
export function useContentTextPageReader(doc:PdfDocument,page:PageModel,sourceEditing:boolean){
 const bytes=useEditorStore(s=>s.opened?.bytes),overlays=useEditorStore(s=>s.model.overlays),chains=useEditorStore(s=>s.model.flowChains);
 const filtered=useMemo(()=>{
  const pageEdits=sourceEditing?[]:overlays.filter((o):o is ContentTextOverlay=>o.type==='contentText' && o.pageId===page.id);
  // Only the chains these edits flow through change what the page reads.
  const linked=new Set(pageEdits.flatMap(o=>o.flowChainId?[o.flowChainId]:[]));
  const flowChains:readonly TextFlowChain[]|undefined=linked.size?chains?.filter(c=>linked.has(c.id)):undefined;
  return {overlays:pageEdits,flowChains};
 },[sourceEditing,overlays,chains,page.id]);
 const edits=useStableByContent(filtered);
 return useCallback((options:Parameters<PdfEngine['pageText']>[2])=>readEditedPageText(doc,page,bytes,edits.overlays,edits.flowChains,options),[doc,page,bytes,edits]);
}
function useStableByContent<T>(value:T):T{
 const key=JSON.stringify(value);
 const [held,setHeld]=useState({key,value});
 if(held.key===key)return held.value;
 setHeld({key,value});
 return value;
}
