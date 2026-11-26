import {expect,test} from 'bun:test';
import {substituteFontName} from './substituteFonts';
import {prepareFallback} from './fallbackFont';
import {PDFDocument} from 'pdf-lib';
import {readFile} from 'node:fs/promises';
for(const [label,source,flags,text,name]of [
 ['subset serif','ABCDEF+TimesNewRomanPSMT',0,'Hello','LiberationSerif-Regular.ttf'],
 ['typesetting serif','CMR10',0,'Hello','LiberationSerif-Regular.ttf'],['symbol face','CMSY10',0,'x','LiberationSerif-Regular.ttf'],
 ['typesetting sans','CMSS10',0,'Hello','LiberationSans-Regular.ttf'],
 ['bold italic sans','Arial-BoldItalicMT',0,'Hello','LiberationSans-BoldItalic.ttf'],
 ['metric sans','Calibri-Bold',0,'Hello','Carlito-Bold.ttf'],
 ['geometric sans','AvantGarde-Book',0,'Hello','TeXGyreAdventor-Regular.otf'],
 ['Han','Times',0,'漢字','NotoSansSC-Regular.otf'],['mixed Han and kana','Times',0,'漢字かな','NotoSansJP-Regular.otf'],
 ['mixed Hangul and Latin','Times',0,'ㄱéㄴ','NotoSansKR-Regular.otf'],
]as const)test(`substitute ${label} with ${name}`,()=>expect(substituteFontName(source,flags,text)).toBe(name));
// Carlito is covered by fallbackFont.test's extended-Latin readback.
for(const family of ['Caladea','TeXGyreAdventor'])for(const style of ['Regular','Bold','Italic','BoldItalic'])test(`${family} ${style} creates a verified searchable Type0 subset`,async()=>{
 const name=`${family}-${style}.${family==='TeXGyreAdventor'?'otf':'ttf'}`,data=await readFile(`node_modules/@docx-editor.dev/fonts/assets/${name}`),copy=Buffer.from(data);
 const result=await prepareFallback(await PDFDocument.create(),'Sub',name,['A','X','é'],{loadFont:async()=>data});
 expect(result.resolved.canEncode!('AXé').ok).toBe(true);expect(data).toEqual(copy);
});
