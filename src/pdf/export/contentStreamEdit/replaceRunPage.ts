// Thin pdf-lib boundary. Decode inherited page content/resources, compile
// completely, then install a NEW stream on this page only. Never mutate fonts
// or shared content objects; refusal does not allocate any indirect objects.
import { decodePDFRawStream, PDFArray, PDFDict, PDFName, PDFNumber, PDFRawStream, PDFRef, type PDFPage } from 'pdf-lib';
import type {RunEnvironment} from './textSafety';
import { coalesceContentStreams } from './tokenizer';
import { contentFontInfo } from './glyphWidths';
import { createFontCoverage } from '../fontCoverage/coverage';
import { fontInputFromDict } from '../fontCoverage/pdfLibAdapter';
import { stage5Type1, type Type1Options } from '../fontCoverage/type1Support';
import { assertType1Source, surgicalType1Encoder } from '../fontCoverage/type1Surgical';
import { pageRunPlan, type PageRunPlan } from './pageRunPlan';
import { runToUnicode } from './runToUnicode';
import { recoverRunUnicode } from './runFontUnicode';
import { replaceRuns, sourceFingerprint, type Refusal, type ResolvedRunFont, type Overflow } from './replaceRun';

export type PageRunResult = ({ ok: true; bytes: Uint8Array } | (Refusal & { bytes?: Uint8Array })) & { overflow?: Overflow };

function decoded(raw: unknown): Uint8Array {
  if (!(raw instanceof PDFRawStream)) throw Error('unsupported content stream');
  return raw.dict.has(PDFName.of('Filter')) ? decodePDFRawStream(raw).decode() : raw.getContents();
}
export function inspectRunPage(page: PDFPage):
  | { ok: true; bytes: Uint8Array; sourceHash: string }
  | { ok: false; code:'unsupported-state'; reason: string } {
  try {
    const raw = page.node.Contents();
    const parts = raw instanceof PDFArray
      ? Array.from({ length: raw.size() }, (_, i) => decoded(raw.lookup(i))) : raw ? [decoded(raw)] : [];
    const bytes = parts.length ? coalesceContentStreams(parts) : new Uint8Array();
    return { ok: true, bytes, sourceHash: sourceFingerprint(bytes) };
  } catch(e){if(e instanceof TypeError || e instanceof ReferenceError)throw e;return{ok:false,code:'unsupported-state',reason:String(e)};}
}
export function resolveRunFonts(page: PDFPage, options: Type1Options = {}): ResolvedRunFont[] {
  const dict = page.node.Resources()?.lookupMaybe(PDFName.of('Font'), PDFDict);
  if (!dict) return [];
  const encodingByObject = new Map<PDFDict, Pick<ResolvedRunFont, 'canEncode' | 'assertSource' | 'unicodeByCode' | 'substituteOnly'>>();
  return dict.entries().flatMap(([name, ref]) => {
    if (!(ref instanceof PDFRef)) return [];
    const font = dict.context.lookup(ref);
    if (!(font instanceof PDFDict)) return [];
    const checked = contentFontInfo(font, options);
    // Type1 proof failures only govern edits. Keep explicit PDF widths for
    // placement, including untargeted fonts before the addressed show.
    const info = checked.ok ? checked : contentFontInfo(font,{sourceReuse:false,standard14Afm:options.standard14Afm});
    if (!info.ok) return [];
    let encoding = encodingByObject.get(font);
    if (!encoding) {
      // Source labels may be recovered independently of replacement coverage.
      // Rewritten text still requires the original font's ToUnicode proof.
      const raw = font.lookup(PDFName.of('ToUnicode'));
      const mapping = raw instanceof PDFRawStream
        ? runToUnicode(new TextDecoder('latin1').decode(decoded(raw)), info.bytesPerCode)
        : new Map<number, string>();
      const input = fontInputFromDict(font);
      const coverage = createFontCoverage(input, options);
      // Global parser failures have no source proof. Keep their legacy
      // unverified encoder so opting in cannot block bundled-font fallback.
      // Parsed per-code failures still guard identity/metrics before reuse.
      const type1Reuse = (options.sourceReuse ?? stage5Type1.sourceReuse) && coverage.subtype === 'Type1'
        && coverage.mappings !== undefined && !coverage.failures?.some(d => !d.hex);
      const sourceEncoding: Pick<ResolvedRunFont, 'canEncode' | 'assertSource'> = type1Reuse ? {
        canEncode: surgicalType1Encoder(coverage),
        assertSource: codes => assertType1Source(coverage, codes),
      } : { canEncode: coverage.canEncode };
      if (!type1Reuse && coverage.verification === 'unverified') {
        const reason = coverage.missing.find(m => !m.code)?.reason ?? 'source font coverage unverified';
        sourceEncoding.canEncode = text => ({ ok: false, reason, firstMissing: new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)[Symbol.iterator]().next().value?.segment ?? '', offset: 0 });
      }
      encoding = {
        ...recoverRunUnicode(input, info.bytesPerCode, mapping, sourceEncoding, options),
        ...(coverage.failures?.some(failure => failure.code === 'font-program-missing') ? { substituteOnly: true } : {}),
      };
      encodingByObject.set(font, encoding);
    }
    return [{ ...info, resourceName: name.decodeText(), objectId: ref.toString(), ...encoding }];
  });
}
export function markedContentProperties(page: PDFPage): Map<string, readonly string[] | null> {
  const resolved = new Map<string, readonly string[] | null>();
  try {
    const properties = page.node.Resources()?.lookupMaybe(PDFName.of('Properties'), PDFDict);
    for (const [name, raw] of properties?.entries() ?? []) {
      try {
        const dict = properties!.context.lookup(raw);
        resolved.set(name.decodeText(), dict instanceof PDFDict ? dict.keys().map(k => k.decodeText()) : null);
      } catch { resolved.set(name.decodeText(), null); }
    }
  } catch { /* An unresolvable /Properties dictionary leaves named spans unsafe. */ }
  return resolved;
}
export function runPageEnvironment(page:PDFPage):RunEnvironment {
  const markedContentMcids=new Map<string,number>();
  try{
    const properties=page.node.Resources()?.lookupMaybe(PDFName.of('Properties'),PDFDict);
    for(const[name,raw]of properties?.entries()??[]){
      try{
        const dict=properties!.context.lookup(raw),id=dict instanceof PDFDict?dict.lookupMaybe(PDFName.of('MCID'),PDFNumber)?.asNumber():undefined;
        if(id!==undefined&&Number.isSafeInteger(id)&&id>=0)markedContentMcids.set(name.decodeText(),id);
      }catch{ /* Unresolved MCIDs cannot authorize a tagged rewrite. */ }
    }
  }catch{ /* Unrelated plain text must survive malformed /Properties. */ }
  const extGStates=new Map<string,{setsFont:boolean;safe:boolean}>();
  const allowed=new Set(['Type','Font','LW','LC','LJ','ML','D','RI','OP','op','OPM','CA','ca','AIS','TK','BM','SA','SM','TR','TR2','BG','BG2','UCR','UCR2','HT','FL','SMask']);
  const states=page.node.Resources()?.lookupMaybe(PDFName.of('ExtGState'),PDFDict);
  for(const[name,raw]of states?.entries()??[]){const dict=states!.context.lookup(raw);if(dict instanceof PDFDict)extGStates.set(name.decodeText(),{setsFont:dict.has(PDFName.of('Font')),safe:dict.keys().every(k=>allowed.has(k.decodeText()))});}
  return {markedContentProperties:markedContentProperties(page),markedContentMcids,extGStates};
}
export function replaceRunPage(page: PDFPage, plan: PageRunPlan, options: Type1Options = {}): PageRunResult {
  const source = inspectRunPage(page);
  if (!source.ok) return source;
  try {
    const result = replaceRuns(source.bytes, resolveRunFonts(page, options), { ...pageRunPlan(plan), ...runPageEnvironment(page) });
    if (result.ok && result.bytes !== source.bytes) {
      const stream = page.doc.context.flateStream(result.bytes);
      page.node.set(PDFName.of('Contents'), page.doc.context.register(stream));
    }
    return result;
  } catch (e) { if(e instanceof TypeError || e instanceof ReferenceError)throw e;return {ok:false,code:"unsupported-state",bytes:source.bytes,reason:String(e)}; }
}
