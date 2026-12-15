import '../../test/setupDom';
import '../../i18n';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach,beforeEach,expect,test} from 'bun:test';
import { FindPanel } from './FindPanel';
import {TextHighlightLayer} from './TextHighlightLayer';
import {ShioriTextLayer} from '../../pdf/render/textLayer';
import {ContentTextPreviewSurface} from './ContentTextPreviewSurface';
import {fixture,model,overlay} from '../../pdf/export/contentText/fixtures.test-support';
import {fakePdfDocument,withFakePdfEngine} from '../../test/fakePdfEngine';
import { pageTextFromPdfiumGlyphs, type PdfiumGlyph } from '../../pdf/engine/pdfiumText';
import {useEditorStore} from '../store/store';
const initial=useEditorStore.getState(),original=fakePdfDocument(),derived=fakePdfDocument();
const text=(str:string)=>({content:{items:[{str,dir:'ltr' as const,transform:[10,0,0,10,50,100],width:30,height:10,fontName:'f',hasEOL:false}],styles:{f:{fontFamily:'sans-serif',ascent:.8,descent:-.2,vertical:false}},lang:null},glyphs:null,fontNames:new Map(),faceFamilies:new Map()});
const measuredDoc = fakePdfDocument(), relabelledDoc = fakePdfDocument();
withFakePdfEngine({
  load: async bytes => ({ doc: derived, bytes }),
  pageText: async doc => doc === measuredDoc || doc === relabelledDoc
    ? measuredText(doc === relabelledDoc)
    : text(doc === original ? 'ABCDE' : 'AXCDE'),
  destroy: async () => {},
  renderRegion: () => ({ cancel: () => {}, done: Promise.resolve() }),
});
const canvasProto = window.HTMLCanvasElement.prototype;
const rangeProto = window.Range.prototype;
let context: PropertyDescriptor | undefined;
let client: PropertyDescriptor | undefined;
let bounding: PropertyDescriptor | undefined;
const globals=['Range','Node','DOMRect','Element'] as const;const descriptors=globals.map(k=>Object.getOwnPropertyDescriptor(globalThis,k));
beforeEach(()=>{
 globals.forEach(k=>Object.defineProperty(globalThis,k,{configurable:true,value:window[k]}));
 useEditorStore.setState(initial,true);
 ShioriTextLayer.resetMeasurementsForTest();
 context = Object.getOwnPropertyDescriptor(canvasProto, 'getContext');
 client = Object.getOwnPropertyDescriptor(rangeProto, 'getClientRects');
 bounding = Object.getOwnPropertyDescriptor(rangeProto, 'getBoundingClientRect');
 Object.defineProperty(canvasProto, 'getContext', {
   configurable: true,
   writable: true,
   value(this: HTMLCanvasElement) {
     return {canvas: this, font: '', measureText: (s: string) => ({width: s.length * 6, fontBoundingBoxAscent: 8, fontBoundingBoxDescent: 2}), drawImage: () => {}};
   },
 });
 rangeProto.getClientRects = () => [new DOMRect(50,92,30,10)] as unknown as DOMRectList;
 rangeProto.getBoundingClientRect = () => new DOMRect(50,92,30,10);
});
afterEach(() => {
 cleanup();
 ShioriTextLayer.resetMeasurementsForTest();
 globals.forEach((k,i)=>{const d=descriptors[i];if(d)Object.defineProperty(globalThis,k,d);else Reflect.deleteProperty(globalThis,k);});
 window.getSelection()?.removeAllRanges();
 useEditorStore.setState(initial,true);
 if (context) Object.defineProperty(canvasProto, 'getContext', context);
 else Reflect.deleteProperty(canvasProto, 'getContext');
 if (client) Object.defineProperty(rangeProto, 'getClientRects', client);
 else Reflect.deleteProperty(rangeProto, 'getClientRects');
 if (bounding) Object.defineProperty(rangeProto, 'getBoundingClientRect', bounding);
 else Reflect.deleteProperty(rangeProto, 'getBoundingClientRect');
});
async function mount(tool:'text'|'select'){
 const {doc}=await fixture(),bytes=await doc.save(),page=model([]).pages[0]!,overlays=[overlay()];
 useEditorStore.setState({tool,model:{pages:[page],overlays},opened:{bytes,doc:original,fileName:'test.pdf',fileSize:bytes.length,sourcePages:[page]}});
 const view=render(<div style={{position:'relative'}}><ContentTextPreviewSurface bytes={bytes} page={page} overlays={overlays} scale={1}><TextHighlightLayer doc={original} page={page} pageIndex={0} scale={1} layerScale={1}/></ContentTextPreviewSurface></div>);
 await waitFor(()=>expect(view.container.querySelector('.shioriTextLayer span')).not.toBeNull());
 const root=view.container.querySelector<HTMLElement>('.shioriTextLayer')!;
 root.getBoundingClientRect=()=>new DOMRect(0,0,300,200);
 return{view,root};
}
function select(root:HTMLElement){const range=document.createRange();range.selectNodeContents(root.querySelector('span')!);const s=window.getSelection()!;s.removeAllRanges();s.addRange(range);document.dispatchEvent(new Event('selectionchange'));}
test('the text tool copies edited text while original geometry remains available for a new edit',async()=>{
 const{root}=await mount('text');await waitFor(()=>expect(root.querySelector('span')!.textContent).toBe('AXCDE'));
 act(()=>select(root));expect(window.getSelection()!.isCollapsed).toBe(false);expect(root.contains(window.getSelection()!.anchorNode)).toBe(true);expect(root.contains(window.getSelection()!.focusNode)).toBe(true);expect(window.getSelection()!.getRangeAt(0).intersectsNode(root.querySelector('span')!)).toBe(true);let copied='';const event=new Event('copy',{bubbles:true,cancelable:true});Object.defineProperty(event,'clipboardData',{value:{setData:(_type:string,value:string)=>{copied=value;}}});document.dispatchEvent(event);// Happy DOM does not perform the browser's default clipboard write.
 expect(event.defaultPrevented?copied:window.getSelection()!.toString()).toBe('AXCDE');
});
test('an annotation added elsewhere keeps the edited page text layer and the reader selection',async()=>{
 const{root}=await mount('select');await waitFor(()=>expect(root.querySelector('span')!.textContent).toBe('AXCDE'));
 act(()=>select(root));const span=root.querySelector('span')!;
 const highlight={id:'h',type:'highlight' as const,pageId:'q',rects:[{x:10,y:10,w:20,h:10}],color:'#ffeb3b',opacity:.4};
 act(()=>useEditorStore.setState(s=>({model:{...s.model,overlays:[...s.model.overlays,highlight]}})));
 await act(()=>new Promise(resolve=>setTimeout(resolve,30)));
 expect(root.querySelector('span')).toBe(span);expect(span.isConnected).toBe(true);
 expect(window.getSelection()!.isCollapsed).toBe(false);expect(window.getSelection()!.getRangeAt(0).intersectsNode(span)).toBe(true);
});
test('a local activity timestamp leaves the edited words selected for copy', async () => {
  const { root } = await mount('select');
  act(() => select(root));
  const selection = window.getSelection();
  expect(selection?.toString()).toBe('AXCDE');
  act(() => useEditorStore.setState(s => ({
    model: { ...s.model, overlays: [overlay({ localActivityAt: 42 })] },
  })));
  expect(root.contains(selection?.anchorNode ?? null)).toBe(true);
  expect(selection?.toString()).toBe('AXCDE');
});

test('undo while typing restores the source and keeps obsolete edits out of the text layer', async () => {
  const { root } = await mount('text');
  expect(root.textContent).toContain('AXCDE');
  for (const text of ['AX', 'AXC', 'AXCD']) {
    const draft = overlay({ text });
    act(() => useEditorStore.setState(s => ({
      editingOverlayId: draft.id,
      model: { ...s.model, overlays: [draft] },
    })));
    expect(root.textContent).toBe('');
  }
  act(() => useEditorStore.setState(s => ({
    editingOverlayId: null,
    model: { ...s.model, overlays: [] },
  })));
  await waitFor(() => expect(root.textContent).toContain('ABCDE'));
  act(() => select(root));
  await act(() => new Promise<void>(resolve => window.setTimeout(resolve, 400)));
  expect(window.getSelection()?.toString()).toBe('ABCDE');
  expect(root.contains(window.getSelection()?.anchorNode ?? null)).toBe(true);
});

test('a typing pause publishes the edited words for selection and blur keeps them selected', async () => {
  const { root } = await mount('text');
  act(() => useEditorStore.setState(s => ({ model: { ...s.model, overlays: [] } })));
  await waitFor(() => expect(root.textContent).toContain('ABCDE'));
  const draft = overlay();
  act(() => useEditorStore.setState(s => ({
    editingOverlayId: draft.id,
    model: { ...s.model, overlays: [draft] },
  })));
  expect(root.textContent).toBe('');
  await waitFor(() => expect(root.textContent).toContain('AXCDE'));
  act(() => select(root));
  act(() => useEditorStore.setState({ editingOverlayId: null }));
  expect(root.contains(window.getSelection()?.anchorNode ?? null)).toBe(true);
  expect(window.getSelection()?.toString()).toBe('AXCDE');
});

test('find highlight paints above the edited-page canvas outside the text stacking context',async()=>{
 const{view,root}=await mount('select');act(()=>useEditorStore.getState().setSearchMatchHighlight({pageId:'p',charStart:1,charEnd:2}));
 await waitFor(()=>expect(view.container.querySelector('svg rect')).not.toBeNull());
 const svg=view.container.querySelector('svg')!,canvas=view.container.querySelector('canvas[data-content-text-preview]')! as HTMLCanvasElement;
 expect(root.contains(svg)).toBe(false);expect(Number(svg.style.zIndex)).toBeGreaterThan(Number(canvas.style.zIndex));expect(svg.style.pointerEvents).toBe('none');
});
test('text-tool selection paints edited geometry above the preview canvas',async()=>{
 const{view,root}=await mount('text');act(()=>select(root));
 await waitFor(()=>expect(view.container.querySelector('[data-shiori-selection-preview] rect')).not.toBeNull());
 const svg=view.container.querySelector<SVGElement>('[data-shiori-selection-preview]')!,canvas=view.container.querySelector('canvas[data-content-text-preview]')! as HTMLCanvasElement;
 expect(root.contains(svg)).toBe(false);expect(Number(svg.style.zIndex)).toBeGreaterThan(Number(canvas.style.zIndex));expect(svg.style.pointerEvents).toBe('none');
});

function measuredText(relabelled = false) {
  const glyph = (text: string, left: number, right: number): PdfiumGlyph => ({
    text, origin: [left, 145], end: [right, 145], angle: 0, generated: false,
    fontSize: 30, fontName: 'Example', fontFlags: 0, ascent: 24, descent: -6,
  });
  const measured = pageTextFromPdfiumGlyphs([
    glyph('I', 50, 79), glyph('W', 79, 92), glyph('ffi', 92, 112),
  ], null);
  if (relabelled) Object.assign(measured.content.items[0]!, { actualText: 'custom label' });
  return measured;
}

for (const [word, rotation, charStart, expectedStart, expectedWidth] of [
  ['the narrower W', 0, 1, 138, 26],
  ['a rotated W', 90, 1, 138, 26],
  ['part of the ffi ligature', 0, 3, 164, 40],
] as const) {
  test(`Find highlights the painted cell of ${word} on a cropped page at 2×`, async () => {
    const page = { ...model([]).pages[0]!, rotation, originXPt: 10 };
    const view = render(<TextHighlightLayer
      doc={measuredDoc} page={page} pageIndex={0} scale={2} layerScale={2}
    />);
    await waitFor(() => expect(view.container.querySelector('.shioriTextLayer span')?.textContent).toBe('IWffi'));
    act(() => useEditorStore.getState().setSearchMatchHighlight({
      pageId: page.id, charStart, charEnd: charStart + 1,
    }));
    await waitFor(() => expect(view.container.querySelector('svg rect')).not.toBeNull());
    const rect = view.container.querySelector('svg rect')!;
    // This fixture's DOM Range always reports the same 30 px wide line.
    // The highlight follows the PDF's advances, including the crop origin.
    expect(Number(rect.getAttribute(rotation ? 'y' : 'x'))).toBeCloseTo(expectedStart);
    expect(Number(rect.getAttribute(rotation ? 'height' : 'width'))).toBeCloseTo(expectedWidth);
  });
}

test('Find follows the display scale while the text layout is still at the old zoom', async () => {
  const page = model([]).pages[0]!;
  const view = render(<TextHighlightLayer
    doc={measuredDoc} page={page} pageIndex={0} scale={2} layerScale={1}
  />);
  await waitFor(() => expect(view.container.querySelector('.shioriTextLayer span')?.textContent).toBe('IWffi'));
  act(() => useEditorStore.getState().setSearchMatchHighlight({ pageId: page.id, charStart: 0, charEnd: 1 }));
  await waitFor(() => expect(view.container.querySelector('svg rect')).not.toBeNull());
  const rect = view.container.querySelector('svg rect')!;
  expect(rect.closest('svg')!.getAttribute('width')).toBe('600');
  expect(Number(rect.getAttribute('x'))).toBeCloseTo(100);
  expect(Number(rect.getAttribute('width'))).toBeCloseTo(58);
});

test('Find keeps the full range when an ActualText label differs from the painted characters', async () => {
  const page = model([]).pages[0]!;
  const view = render(<TextHighlightLayer
    doc={relabelledDoc} page={page} pageIndex={0} scale={2} layerScale={2}
  />);
  await waitFor(() => expect(view.container.querySelector('.shioriTextLayer span')).not.toBeNull());
  act(() => useEditorStore.getState().setSearchMatchHighlight({ pageId: page.id, charStart: 1, charEnd: 2 }));
  await waitFor(() => expect(view.container.querySelector('svg rect')).not.toBeNull());
  const rect = view.container.querySelector('svg rect')!;
  expect(Number(rect.getAttribute('x'))).toBeCloseTo(50);
  expect(Number(rect.getAttribute('width'))).toBeCloseTo(30);
});

test('Find reveals a line once and repaints it without moving a remounted page', async () => {
  const pages = model([]).pages;
  const page = pages[0];
  if (!page) throw new Error('Expected one fixture page');
  const editor = (mountId: number) => (
    <>
      <FindPanel doc={measuredDoc} pages={pages} open onClose={() => undefined} />
      <div data-testid="page">
        <TextHighlightLayer key={mountId} doc={measuredDoc} page={page} pageIndex={0} scale={1} layerScale={1} />
      </div>
    </>
  );
  const view = render(editor(1));
  // The match lies outside the scrollport, as it does
  // when scrolling back to a page that just entered the overscan range.
  view.container.style.overflowY = "auto";
  view.container.getBoundingClientRect = () => new DOMRect(0, 900, 500, 300);
  const input = await view.findByPlaceholderText("Find in document");
  await userEvent.setup().type(input, 'W');
  await waitFor(() => expect(useEditorStore.getState().pageJump?.offsetY).toBeGreaterThan(0));
  act(() => useEditorStore.setState({ pageJump: null }));
  view.rerender(editor(2));
  await waitFor(() => expect(view.getByTestId('page').querySelector('svg rect')).not.toBeNull());
  expect(useEditorStore.getState().pageJump).toBeNull();
  fireEvent.keyDown(input, { key: 'Enter' });
  await waitFor(() => expect(useEditorStore.getState().pageJump?.offsetY).toBeGreaterThan(0));
});
