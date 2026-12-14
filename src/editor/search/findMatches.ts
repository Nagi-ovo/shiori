import {
  CLUSTER_START_STRIDE,
  searchClusterLocator,
  searchClusters,
} from "./searchClusters";
import { FULL_CASE_FOLD_OVERRIDES } from "./unicodeCaseFold";

export type SearchPageText = {
  pageId: string;
  pageNumber: number;
  text: string;
};

export type SearchSnippet = {
  before: string;
  match: string;
  after: string;
};

export type SearchMatch = {
  pageId: string;
  pageNumber: number;
  /** Start/end in the original page text, never in the folded string. */
  index: number;
  end: number;
  snippet: SearchSnippet;
};

export type FindMatchesResult = {
  matches: SearchMatch[];
  /** True when the safe UI result cap hid at least one later match. */
  truncated: boolean;
};

export type IndexedSearchPage = Pick<
  SearchPageText,
  "pageId" | "pageNumber"
> & {
  index: SearchTextIndex;
};

export type SearchTextIndex = {
  /** The caller-provided text that match ranges address. */
  text: string;
  /** Whitespace-normalized, locale-independent Unicode-folded search text. */
  folded: string;
  /** Sparse spans where normalization changes string length. Everywhere
   * else source offsets advance one-for-one with folded offsets. */
  mappingExceptions: SearchMappingException[];
  /** Sparse grapheme cluster starts in `text`, one per stride, from which
   * a match is snapped to whole graphemes without a mapping per mark. */
  clusterStarts: number[];
};

type SearchMappingException = {
  kind: "cluster" | "gap";
  foldedStart: number;
  foldedEnd: number;
  sourceStart: number;
  sourceEnd: number;
  deltaAfter: number;
};

export type CompiledSearchQuery = {
  folded: string;
};

export type SearchSourceRange = { index: number; end: number };

export type SearchIgnoredRange = { start: number; end: number };

const SNIPPET_CONTEXT = 42;
export const MAX_FIND_MATCHES = 10_000;
export const MAX_SEARCH_MAPPING_EXCEPTIONS = 50_000;
export const MAX_DOCUMENT_SEARCH_MAPPING_EXCEPTIONS = 100_000;

export class SearchTextLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SearchTextLimitError";
  }
}

export function findMatches(
  pages: SearchPageText[],
  rawQuery: string,
): SearchMatch[] {
  return findMatchesWithStatus(pages, rawQuery).matches;
}

export function findMatchesWithStatus(
  pages: SearchPageText[],
  rawQuery: string,
): FindMatchesResult {
  return findMatchesInSearchIndexes(indexSearchPages(pages), rawQuery);
}

export function indexSearchPages(
  pages: SearchPageText[],
  options: { maxMappingExceptions?: number } = {},
): IndexedSearchPage[] {
  let remainingMappings = safeMappingBudget(
    options.maxMappingExceptions,
    MAX_DOCUMENT_SEARCH_MAPPING_EXCEPTIONS,
  );
  return pages.map((page) => {
    const index = buildSearchTextIndex(
      page.text,
      Math.min(MAX_SEARCH_MAPPING_EXCEPTIONS, remainingMappings),
    );
    remainingMappings -= index.mappingExceptions.length;
    return {
      pageId: page.pageId,
      pageNumber: page.pageNumber,
      index,
    };
  });
}

/** `ranges` lists a page's matches; the default searches `page.index`. */
export function findMatchesInSearchIndexes<Page extends IndexedSearchPage>(
  pages: readonly Page[],
  rawQuery: string,
  ranges: (page: Page, query: CompiledSearchQuery) => Iterable<SearchSourceRange> = (page, query) =>
    iterateSearchRanges(page.index, query),
): FindMatchesResult {
  const query = compileSearchQuery(rawQuery);
  if (!query.folded) return { matches: [], truncated: false };

  const matches: SearchMatch[] = [];
  for (const page of pages) {
    for (const range of ranges(page, query)) {
      if (matches.length >= MAX_FIND_MATCHES) {
        return { matches, truncated: true };
      }
      matches.push({
        pageId: page.pageId,
        pageNumber: page.pageNumber,
        ...range,
        snippet: makeSearchSnippet(
          page.index.text,
          range.index,
          range.end,
        ),
      });
    }
  }
  return { matches, truncated: false };
}

/**
 * Build the shared search representation used by CLI search and quote
 * anchors. Both input text and queries go through this exact transform:
 * Unicode whitespace folds to one ASCII space, leading/trailing whitespace
 * disappears, and case folding is locale-independent. The range table is
 * load-bearing because lowercase expansion (notably `İ` -> `i` + dot) means
 * folded offsets cannot safely index the original string.
 */
export function buildSearchTextIndex(
  text: string,
  maxMappingExceptions = MAX_SEARCH_MAPPING_EXCEPTIONS,
  ignoredSourceRanges: readonly SearchIgnoredRange[] = [],
): SearchTextIndex {
  const mappingLimit = safeMappingBudget(
    maxMappingExceptions,
    MAX_SEARCH_MAPPING_EXCEPTIONS,
  );
  const ignoredRanges = normalizeIgnoredRanges(text, ignoredSourceRanges);
  assertSearchMappingWithinLimit(text, mappingLimit, ignoredRanges);
  let folded = "";
  const mappingExceptions: SearchMappingException[] = [];
  let pendingWhitespace: { start: number; end: number } | null = null;
  let ignoredIndex = 0;
  const clusterStarts: number[] = [];

  const append = (
    chunk: string,
    start: number,
    end: number,
    wholeCluster = false,
  ) => {
    const foldedStart = folded.length;
    folded += chunk;
    const foldedEnd = folded.length;
    if (wholeCluster || chunk.length !== end - start) {
      if (mappingExceptions.length >= mappingLimit) {
        throw mappingLimitError(mappingLimit);
      }
      mappingExceptions.push({
        kind: "cluster",
        foldedStart,
        foldedEnd,
        sourceStart: start,
        sourceEnd: end,
        deltaAfter: end - foldedEnd,
      });
    }
  };

  const skipLeading = (end: number) => {
    if (mappingExceptions.length >= mappingLimit) throw mappingLimitError(mappingLimit);
    mappingExceptions.push({
      kind: "gap",
      foldedStart: 0,
      foldedEnd: 0,
      sourceStart: 0,
      sourceEnd: end,
      deltaAfter: end,
    });
  };

  const skipIgnored = (range: SearchIgnoredRange) => {
    const last = mappingExceptions.at(-1);
    if (last?.kind === "gap" && continuesSpacing(text, ignoredRanges[ignoredIndex - 1], range)) {
      last.foldedEnd = folded.length;
      last.sourceEnd = range.end;
      last.deltaAfter = range.end - folded.length;
      return;
    }
    if (mappingExceptions.length >= mappingLimit) throw mappingLimitError(mappingLimit);
    mappingExceptions.push({
      kind: "gap",
      foldedStart: folded.length,
      foldedEnd: folded.length,
      sourceStart: range.start,
      sourceEnd: range.end,
      deltaAfter: range.end - folded.length,
    });
  };

  for (const { segment, start, end } of searchClusters(text)) {
    if (start >= (clusterStarts.at(-1) ?? -CLUSTER_START_STRIDE) + CLUSTER_START_STRIDE) {
      clusterStarts.push(start);
    }
    while (
      ignoredIndex < ignoredRanges.length &&
      ignoredRanges[ignoredIndex]!.end <= start
    ) {
      ignoredIndex += 1;
    }
    const ignored = ignoredRanges[ignoredIndex];
    if (ignored && ignored.start <= start) {
      if (end > ignored.end) {
        throw invalidIgnoredRange(ignored);
      }
      if (start === ignored.start) skipIgnored(ignored);
      continue;
    }
    if (ignored && ignored.start < end) throw invalidIgnoredRange(ignored);
    if (/^\s+$/u.test(segment)) {
      pendingWhitespace = pendingWhitespace
        ? { start: pendingWhitespace.start, end }
        : { start, end };
      continue;
    }
    if (pendingWhitespace) {
      if (folded.length > 0) {
        append(" ", pendingWhitespace.start, pendingWhitespace.end);
      } else {
        skipLeading(pendingWhitespace.end);
      }
    }
    pendingWhitespace = null;
    const foldedSegment = deterministicCaseFold(segment);
    append(
      foldedSegment,
      start,
      end,
      requiresWholeClusterMapping(segment, foldedSegment),
    );
  }

  return {
    text,
    folded,
    mappingExceptions,
    clusterStarts,
  };
}

export function compileSearchQuery(rawQuery: string): CompiledSearchQuery {
  // JSON can carry lone UTF-16 surrogates even though normal keyboard/CLI
  // input cannot. Letting one match half of a valid astral character would
  // return a half-code-point range and produce half-width anchor geometry.
  if (hasUnpairedSurrogate(rawQuery)) return { folded: "" };
  return { folded: buildSearchTextIndex(rawQuery).folded };
}

function hasUnpairedSurrogate(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

export function* iterateMatchesInSearchIndex(
  page: Pick<SearchPageText, "pageId" | "pageNumber">,
  index: SearchTextIndex,
  query: CompiledSearchQuery,
): Generator<SearchMatch> {
  for (const range of iterateSearchRanges(index, query)) {
    yield {
      pageId: page.pageId,
      pageNumber: page.pageNumber,
      ...range,
      snippet: makeSearchSnippet(index.text, range.index, range.end),
    };
  }
}

/** Range-only iterator for callers that need to count many matches without
 * allocating a snippet object for every occurrence. */
export function* iterateSearchRanges(
  index: SearchTextIndex,
  query: CompiledSearchQuery,
): Generator<SearchSourceRange> {
  if (!query.folded) return;
  const clusters = searchClusterLocator(index.text, index.clusterStarts);
  let from = 0;
  while (from < index.folded.length) {
    const foldedStart = index.folded.indexOf(query.folded, from);
    if (foldedStart === -1) return;
    const foldedEnd = foldedStart + query.folded.length;
    if (splitsCodePoint(index, foldedStart) || splitsCodePoint(index, foldedEnd)) {
      from = foldedStart + 1;
      continue;
    }
    // Snap outward to whole graphemes, so a base letter finds its pointed
    // or signed form and a word's prefix the word. A mapping exception is
    // already a whole cluster; any other cluster maps one-for-one, so its
    // source growth is folded growth too. Storing these boundaries instead
    // would cost a mapping per Hebrew, Arabic, Thai or Indic grapheme.
    const last = sourceRangeAt(index, foldedEnd - 1);
    const end = clusters.end(last.end);
    yield { index: clusters.start(sourceRangeAt(index, foldedStart).start), end };
    from = last.foldedEnd + end - last.end;
  }
}

function mappingAt(index: SearchTextIndex, foldedOffset: number): SearchMappingException | null {
  const exceptions = index.mappingExceptions;
  let low = 0;
  let high = exceptions.length - 1;
  let nearest: SearchMappingException | null = null;
  while (low <= high) {
    const middle = (low + high) >>> 1;
    const candidate = exceptions[middle]!;
    if (candidate.foldedStart <= foldedOffset) {
      nearest = candidate;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return nearest;
}

/** The source span of the folded unit at `foldedOffset`, and where it ends. */
function sourceRangeAt(
  index: SearchTextIndex,
  foldedOffset: number,
): { start: number; end: number; foldedEnd: number } {
  const nearest = mappingAt(index, foldedOffset);
  if (nearest && foldedOffset < nearest.foldedEnd) {
    if (nearest.kind === "gap") {
      const start = nearest.sourceStart + 1 + 2 * (foldedOffset - nearest.foldedStart);
      return { start, end: start + 1, foldedEnd: foldedOffset + 1 };
    }
    return {
      start: nearest.sourceStart,
      end: nearest.sourceEnd,
      foldedEnd: nearest.foldedEnd,
    };
  }
  const delta = nearest?.deltaAfter ?? 0;
  return {
    start: foldedOffset + delta,
    end: foldedOffset + delta + 1,
    foldedEnd: foldedOffset + 1,
  };
}

function deterministicCaseFold(character: string): string {
  // Apply compatibility decomposition plus the pinned Unicode default full
  // case fold to an entire normalization cluster, then recompose. PDF fonts
  // frequently expose CJK compatibility ideographs/radicals or fullwidth
  // forms while users type their ordinary equivalents. Whole-cluster source
  // mapping still prevents a match from returning half a ligature/grapheme.
  let folded = "";
  for (const codePoint of character.normalize("NFKD")) {
    folded += FULL_CASE_FOLD_OVERRIDES[codePoint] ?? codePoint.toLowerCase();
  }
  return folded.normalize("NFKC");
}

// A vertical book can have hundreds of thousands of layout spaces. Map
// " 生 門 " as one span at stride two. Keep the ordinary mapping for
// anything except a single unchanging BMP cell between two skipped spaces.
function continuesSpacing(
  text: string,
  previous: SearchIgnoredRange | undefined,
  current: SearchIgnoredRange,
): boolean {
  return previous !== undefined && previous.end + 1 === current.start &&
    previous.start + 1 === previous.end && current.start + 1 === current.end &&
    text[previous.start] === " " && text[current.start] === " " &&
    !/\s/u.test(text.charAt(previous.start - 1)) &&
    /[\u3400-\u4dbf\u4e00-\u9fffぁ-ゖァ-ヺ〇々、。・ー]/u.test(text.charAt(previous.end));
}

function assertSearchMappingWithinLimit(
  text: string,
  limit: number,
  ignoredRanges: readonly SearchIgnoredRange[] = [],
): void {
  let mappings = 0;
  let sawVisible = false;
  let whitespaceStart: number | null = null;
  let whitespaceEnd = 0;
  let ignoredIndex = 0;
  for (const { segment, start, end } of searchClusters(text)) {
    while (
      ignoredIndex < ignoredRanges.length &&
      ignoredRanges[ignoredIndex]!.end <= start
    ) {
      ignoredIndex += 1;
    }
    const ignored = ignoredRanges[ignoredIndex];
    if (ignored && ignored.start <= start) {
      if (end > ignored.end) throw invalidIgnoredRange(ignored);
      if (start === ignored.start && !continuesSpacing(text, ignoredRanges[ignoredIndex - 1], ignored)) {
        mappings += 1;
      }
      if (mappings > limit) throw mappingLimitError(limit);
      continue;
    }
    if (ignored && ignored.start < end) throw invalidIgnoredRange(ignored);
    const whitespace = /^\s+$/u.test(segment);
    if (whitespace) {
      whitespaceStart ??= start;
      whitespaceEnd = end;
    } else {
      if (
        whitespaceStart !== null &&
        (!sawVisible || whitespaceEnd - whitespaceStart !== 1)
      ) {
        mappings += 1;
      }
      whitespaceStart = null;
      sawVisible = true;
      const foldedSegment = deterministicCaseFold(segment);
      if (
        foldedSegment.length !== end - start ||
        requiresWholeClusterMapping(segment, foldedSegment)
      ) {
        mappings += 1;
      }
    }
    if (mappings > limit) {
      throw mappingLimitError(limit);
    }
  }
}

function normalizeIgnoredRanges(
  text: string,
  ranges: readonly SearchIgnoredRange[],
): SearchIgnoredRange[] {
  const sorted = ranges.map((range) => {
    if (
      !Number.isSafeInteger(range.start) ||
      !Number.isSafeInteger(range.end) ||
      range.start < 0 ||
      range.end <= range.start ||
      range.end > text.length
    ) {
      throw invalidIgnoredRange(range);
    }
    return { start: range.start, end: range.end };
  }).sort((left, right) => left.start - right.start || left.end - right.end);
  const merged: SearchIgnoredRange[] = [];
  for (const range of sorted) {
    const previous = merged.at(-1);
    if (previous && range.start <= previous.end) {
      previous.end = Math.max(previous.end, range.end);
    } else {
      merged.push(range);
    }
  }
  return merged;
}

function invalidIgnoredRange(range: SearchIgnoredRange): SearchTextLimitError {
  return new SearchTextLimitError(
    `Ignored search range ${String(range.start)}-${String(range.end)} must cover complete in-bounds text clusters`,
  );
}

function mappingLimitError(limit: number): SearchTextLimitError {
  return new SearchTextLimitError(
    `Search text exceeds the remaining ${limit} normalization mapping budget`,
  );
}

function requiresWholeClusterMapping(
  sourceCluster: string,
  foldedCluster: string,
): boolean {
  if (foldedCluster.length !== sourceCluster.length) return false;
  // Canonical normalization can reorder equal-length combining marks. Those
  // output offsets are not linearly related to the source UTF-16 positions,
  // so expose only the whole grapheme cluster rather than a wrong subrange.
  // Emoji sequences and diacritics on alphabetic letters are one character
  // to a reader, so a query never lands inside them either. Indic vowel signs
  // and viramas stay addressable: a word's prefix must still find the word,
  // and mapping every such cluster would exhaust the budget on long texts.
  return (
    Array.from(sourceCluster).length > 1 &&
    (sourceCluster.normalize("NFKD") !== sourceCluster ||
      isAtomicCluster(sourceCluster))
  );
}

function isAtomicCluster(cluster: string): boolean {
  for (const character of cluster) {
    const codePoint = character.codePointAt(0)!;
    if (
      codePoint === 0x200d ||
      codePoint === 0x20e3 ||
      (codePoint >= 0xfe00 && codePoint <= 0xfe0f) ||
      (codePoint >= 0x1f1e6 && codePoint <= 0x1f1ff) ||
      (codePoint >= 0x1f3fb && codePoint <= 0x1f3ff) ||
      (codePoint >= 0xe0020 && codePoint <= 0xe007f) ||
      (codePoint >= 0xe0100 && codePoint <= 0xe01ef)
    ) {
      return true;
    }
  }
  return /^[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}]\p{M}/u.test(cluster);
}

/** True inside the folded expansion of one source code point (ß -> ss,
 * ﬁ -> fi), which has no source offset to snap to: within a mapped
 * cluster, only where some code point prefix of it folds to end. */
function splitsCodePoint(index: SearchTextIndex, offset: number): boolean {
  if (offset <= 0 || offset >= index.folded.length) return false;
  const nearest = mappingAt(index, offset - 1);
  if (!nearest || nearest.kind === "gap" || offset >= nearest.foldedEnd) return false;
  let prefix = "";
  for (const character of index.text.slice(nearest.sourceStart, nearest.sourceEnd)) {
    prefix += character;
    if (deterministicCaseFold(prefix).length === offset - nearest.foldedStart) return false;
  }
  return true;
}

function safeMappingBudget(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? Math.min(value, fallback)
    : fallback;
}

export function makeSearchSnippet(
  text: string,
  index: number,
  matchEnd: number,
): SearchSnippet {
  const start = wordBoundaryStart(text, Math.max(0, index - SNIPPET_CONTEXT), index);
  const end = wordBoundaryEnd(
    text,
    Math.min(text.length, matchEnd + SNIPPET_CONTEXT),
    matchEnd,
  );
  return {
    before: `${start > 0 ? "…" : ""}${text.slice(start, index).trimStart()}`,
    match: text.slice(index, matchEnd),
    after: `${text.slice(matchEnd, end).trimEnd()}${end < text.length ? "…" : ""}`,
  };
}

function wordBoundaryStart(text: string, start: number, matchStart: number): number {
  if (start <= 0 || isBoundary(text, start)) return start;
  // Never scan outside the already-bounded snippet context. A long unbroken
  // word with many matches must stay O(matches * SNIPPET_CONTEXT), not O(n²).
  for (let index = start + 1; index <= matchStart; index += 1) {
    if (isBoundary(text, index)) return index;
  }
  return start;
}

function wordBoundaryEnd(text: string, end: number, matchEnd: number): number {
  if (end >= text.length || isBoundary(text, end)) return end;
  for (let index = end - 1; index >= matchEnd; index -= 1) {
    if (isBoundary(text, index)) return index;
  }
  return end;
}

function isBoundary(text: string, index: number): boolean {
  return index <= 0 || index >= text.length || /\s/.test(text[index - 1] ?? "");
}
