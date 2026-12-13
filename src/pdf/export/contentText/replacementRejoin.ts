import type { RunEdit } from '../contentStreamEdit/replaceRun';
import type { GlyphPlacement, ShowTextState } from '../contentStreamEdit/textState';
import type { ContentOp } from '../contentStreamEdit/tokenizer';
import { PEN_NEUTRAL_OPS } from '../contentStreamEdit/runSpan';
import type { MappedGlyph } from './deletionRejoin';

type WordRejoin = Pick<RunEdit, 'closeUpThrough' | 'wordBoundary'>;
type ReplacementWord = { growthPt: number; suffix: GlyphPlacement[]; shareGrowth: boolean } | { unproved: string };

/** Where a replacement's width change is absorbed: after the rest of its
 * word, at a literal space or a positioning gap wider than local kerning (the
 * boundary deletionRejoin uses), or at the end of the line. The retained
 * suffix (across font and colour changes, not positioning) moves with the
 * replacement's real advance; independent text stays
 * put. Growth is limited so the following word gap keeps at least half its
 * width and 0.15 em (one em at a line end with nothing after it).
 * `unproved` makes the compiler refuse any width change. */
export function replacementRejoin(
  original: string, changeEnd: number, hits: readonly MappedGlyph[], mapped: readonly MappedGlyph[],
  glyphs: readonly GlyphPlacement[], ops: readonly ContentOp[], stateOf: (g: GlyphPlacement) => ShowTextState | undefined,
  decode: (g: GlyphPlacement) => string | undefined,
): ReplacementWord {
  const unproved = (reason: string) => ({ unproved: reason });
  const first = hits[0]!.g, last = hits.at(-1)!.g, state = stateOf(first)!;
  const em = Math.abs(state.fontSizePt ?? state.fontSize);
  let horizontal = true;
  const advanceEnd = (g: GlyphPlacement) => {
    const s = stateOf(g), perUnit = s ? s.fontSize * s.advanceVector.x / 1000 : NaN;
    if (!(perUnit > 0) || Math.abs(s!.advanceVector.y) > 1e-8) horizontal = false;
    return g.coreQuad[0].x + g.tjCompensation * perUnit;
  };
  advanceEnd(first);
  if (!horizontal) return unproved('non-horizontal advance');
  const y = first.coreQuad[0].y;
  const onLine = (g: GlyphPlacement) => Math.abs(g.coreQuad[0].y - y) <= .01;
  const blank = (g: GlyphPlacement) => { const text = decode(g); return text !== undefined && !text.trim(); };
  const maxKern = em * .2;
  const moving = new Set(hits.map(h => h.g));
  const suffix: GlyphPlacement[] = [];
  let end = last, cursor = changeEnd;
  for (let i = glyphs.indexOf(last) + 1; i > 0 && i < glyphs.length; i++) {
    const g = glyphs[i]!;
    if (!onLine(g) || blank(g)) break;
    const step = g.coreQuad[0].x - advanceEnd(end);
    if (step > maxKern) break;
    const owned = mapped.find(m => m.g === g);
    if (owned && owned.start !== cursor && !original.slice(cursor, owned.start).trim()) break;
    if (step < -maxKern) return unproved('word steps back past local kerning');
    if (!owned || owned.start !== cursor) return unproved('word continues past the owned text');
    const between = ops.slice(end.opIndex, g.opIndex + 1).find(op => !PEN_NEUTRAL_OPS.has(op.operator));
    if (between) return unproved(`word crosses ${between.operator}`);
    moving.add(g);
    suffix.push(g);
    cursor = owned.end;
    end = g;
  }
  const right = advanceEnd(end), left = first.coreQuad[0].x;
  if (!horizontal) return unproved('non-horizontal advance');
  let next = Infinity;
  for (const g of glyphs) {
    if (moving.has(g) || !onLine(g) || blank(g)) continue;
    const x = g.coreQuad[0].x;
    if (x >= right - .01) next = Math.min(next, x);
    else if (x > left - .01) return unproved('independent text inside the word');
  }
  const gap = next - right;
  const growthPt = Number.isFinite(gap) ? Math.max(0, gap - Math.max(gap / 2, em * .15)) : em;
  // Only consecutive letters share room. A geometric gap can mark
  // separate words even when the supplied text omitted their space.
  const split = first.opIndex !== last.opIndex || first.arrayItemIndex !== last.arrayItemIndex;
  const startIndex = split ? glyphs.indexOf(first) : -1;
  const continuous = split && hits.every(({ g, start }, i) => {
    if (!i) return true;
    const previous = hits[i - 1]!;
    return glyphs[startIndex + i] === g && start === previous.end && onLine(g) &&
      Math.abs(g.coreQuad[0].x - advanceEnd(previous.g)) <= maxKern && horizontal;
  });
  return { growthPt, suffix, shareGrowth: continuous };
}

/** A change split across shows writes one edit per show. Every edit carries
 * its width change to the same word end (the last one restores in place
 * when the word ends with it). The compiler can combine their shares once
 * it has measured the final encoded advances, including any fallback. */
export function groupRejoin(word: ReplacementWord, groups: number, index: number, lastHit: GlyphPlacement): WordRejoin {
  if ('unproved' in word) return { wordBoundary: word };
  const end = word.suffix.at(-1) ?? (index === groups - 1 ? undefined : lastHit);
  return {
    wordBoundary: {
      growthPt: word.growthPt / groups,
      ...(word.shareGrowth && {
        splitWord: `${lastHit.opIndex}:${lastHit.arrayItemIndex}:${lastHit.byteOffset}`,
      }),
    },
    ...(end && { closeUpThrough: {
      opIndex: end.opIndex, itemIndex: end.arrayItemIndex, byteEnd: end.byteOffset + end.byteLength, gapPt: 0,
    } }),
  };
}
