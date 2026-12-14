import { describe, expect, test } from "bun:test";
import type { PdfPageTextContent, PdfTextItem } from "../../pdf/engine/text";
import {
  buildAnchorPageText,
  iterateAnchorSearchRanges,
} from "../../pdf/annotations/resolveAnchors";
import {
  buildSemanticTextLayerModel,
  semanticRangeToUnitOffsets,
  semanticUnitsToSearchIndex,
  semanticUnitsToString,
} from "../textSelection/semanticText";
import {
  SearchTextLimitError,
  buildSearchTextIndex,
  compileSearchQuery,
  iterateSearchRanges,
} from "./findMatches";
import { findLayoutSearchMatches, indexLayoutSearchPages } from "./layoutSearch";

function column({
  text, x = 300, pitch = 12, eol = "end",
}: {
  text: string;
  x?: number;
  pitch?: number;
  eol?: "end" | "each";
}): PdfTextItem[] {
  const chars = Array.from(text);
  return chars.map((str, i) => ({
    str,
    dir: "ltr",
    transform: [12, 0, 0, 12, x, 720 - pitch * i],
    width: 12,
    height: 12,
    fontName: i % 2 === 0 ? "f1" : "f3",
    hasEOL: eol === "each" || i === chars.length - 1,
  }));
}

function read(items: PdfPageTextContent["items"]) {
  const content = { items, styles: {}, lang: null };
  const { units } = buildSemanticTextLayerModel(content);
  const source = semanticUnitsToSearchIndex(units);
  const pages = indexLayoutSearchPages([{ ...source, pageId: "one", pageNumber: 1 }]);
  return {
    content,
    source,
    copy: semanticUnitsToString(units, { preserveLineBreaks: true }),
    find: (query: string) => findLayoutSearchMatches(pages, query).matches,
  };
}

describe("Find in upright vertical text", () => {
  test("finds a tracked title and a name without moving copy, highlights or quote anchors", () => {
    const { source, copy, find, content } = read([
      ...column({ text: "羅生門", pitch: 15 }),
      ...column({ text: "芥川龍之介", x: 275 }),
    ]);
    expect(source.text).toBe("羅 生 門 芥 川 龍 之 介");
    expect(copy).toBe("羅 生 門\n芥 川 龍 之 介");
    expect(find("羅生門")).toMatchObject([{ index: 0, end: 5 }]);
    expect(find("羅 生 門")).toEqual(find("羅生門"));
    expect(find("生")).toHaveLength(1);
    expect(find("門 芥")).toHaveLength(0);
    expect(find("門芥")).toHaveLength(0);
    expect(find("川龍之")).toMatchObject([{ index: 8, end: 13 }]);
    expect([...semanticRangeToUnitOffsets(source, { start: 8, end: 13 }).keys()])
      .toEqual([4, 5, 6]);
    const page = buildAnchorPageText(1, content, {
      id: "one", sourceIndex: 0, rotation: 0, originXPt: 0, originYPt: 0,
      widthPt: 612, heightPt: 792,
    });
    expect([...iterateAnchorSearchRanges(page, compileSearchQuery("川龍之"))])
      .toEqual([{ index: 8, end: 13 }]);
  });

  test("follows kana, punctuation and regular columns with an EOL on every character", () => {
    const { find } = read([
      ...column({ text: "李白・王之渙・孟浩然" }),
      ...column({ text: "ある日の暮方の事", x: 260, pitch: 12.35, eol: "each" }),
    ]);
    expect(find("李白")).toHaveLength(1);
    expect(find("渙・孟")).toHaveLength(1);
    expect(find("日の暮方")).toHaveLength(1);
  });

  test("keeps ambiguous short stacks, lists and horizontal table cells separate", () => {
    expect(read(column({ text: "甲乙" })).find("甲乙")).toHaveLength(0);
    expect(read(column({ text: "甲乙丙丁", eol: "each" })).find("甲乙")).toHaveLength(0);
    expect(read(column({ text: "甲乙丙丁戊己庚", pitch: 13.5, eol: "each" })).find("甲乙"))
      .toHaveLength(0);
    expect(read(column({ text: "ABC" })).find("ABC")).toHaveLength(0);
    const rows = column({ text: "甲乙丙丁" }).flatMap((item) => [
      { ...item, hasEOL: false },
      { ...item, transform: [12, 0, 0, 12, 390, item.transform[5] ?? 0] },
    ]);
    expect(read(rows).find("甲乙")).toHaveLength(0);
  });

  test("finds two-character bylines between columns without joining the title to the name", () => {
    const title = column({ text: "靜夜思" });
    const name = column({ text: "李白", x: 276 });
    const body = column({ text: "牀前明月光", x: 252 });
    const beside = read([...title, ...name, ...body]);
    expect(beside.find("李白")).toMatchObject([{ index: 6, end: 9 }]);
    expect(beside.find("白牀")).toHaveLength(0);
    const below = read([
      ...title.map((item) => ({ ...item, hasEOL: false })),
      ...name.map((item, i) => ({ ...item, transform: [12, 0, 0, 12, 300, 681 - 12 * i] })),
      ...column({ text: "牀前明月光", x: 270 }),
    ]);
    expect(below.find("李白")).toHaveLength(1);
    expect(below.find("思李")).toHaveLength(0);
    const displaced = body.map((item, i) => ({ ...item, transform: [12, 0, 0, 12, 252, 690 - 12 * i] }));
    for (const items of [
      [...title, ...name], [...name, ...body], [...title, ...name, ...displaced],
      [...title, ...name, ...column({ text: "牀前明月光", x: 100 })],
      [...title, ...name, ...body.map((item) => ({ ...item, height: 13 }))],
      [...title, ...name.map((item) => ({ ...item, hasEOL: false })), ...body],
    ]) {
      expect(read(items).find("李白")).toHaveLength(0);
    }
  });

  test("breaks at geometry and reading-order changes, replacements and actual spaces", () => {
    const title = column({ text: "羅生門" });
    const at = (x: number, y: number) => [12, 0, 0, 12, x, y];
    for (const change of [
      { transform: at(304, 708) }, { transform: at(300, 703) },
      { transform: at(300, 706) },
      { dir: "rtl" }, { height: 9 }, { width: 30 }, { hasEOL: true },
      { str: "生 " }, { str: " 生" }, { actualText: "生" },
    ]) {
      const items = title.map((item, i) => i === 1 ? { ...item, ...change } : item);
      expect(read(items).find("羅生門"), JSON.stringify(change)).toHaveLength(0);
    }
    // Unknown or mixed directions can already join immediate neighbors via
    // the CJK text fallback. Neither side establishes a longer column.
    for (const transform of [at(300, Number.NaN), [0, -12, 12, 0, 300, 696]]) {
      const split = column({ text: "ある日の事" })
        .map((item, i) => i === 2 ? { ...item, transform } : item);
      expect(read(split).find("ある日の事")).toHaveLength(0);
    }
    const begin = { type: "beginMarkedContentProps", actualText: "生" };
    const end = { type: "endMarkedContent" };
    expect(read(title.flatMap<PdfPageTextContent["items"][number]>((item, i) =>
      i === 1 ? [begin, item, end] : [item],
    )).find("羅生門")).toHaveLength(0);
    const broken = column({ text: "ある日の暮方の事" })
      .map((item, i) => i === 2 ? { ...item, hasEOL: true } : item);
    expect(read(broken).find("日の")).toHaveLength(0);
  });
});

describe("mapping regular spaces back to the original characters", () => {
  function joined(text: string, budget: number) {
    const gaps = Array.from(text.matchAll(/ /g), ({ index }) => ({ start: index, end: index + 1 }));
    const page = buildSearchTextIndex(text, budget, gaps);
    return (term: string) => [...iterateSearchRanges(page, compileSearchQuery(term))];
  }

  test("a long column still fits one mapping and returns interior and repeated ranges", () => {
    const find = joined("日 月 星 日 月 星 羅 生 門", 1);
    expect(find("日月")).toEqual([{ index: 0, end: 3 }, { index: 6, end: 9 }]);
    expect(find("星")).toEqual([{ index: 4, end: 5 }, { index: 10, end: 11 }]);
    expect(find("羅生門")).toEqual([{ index: 12, end: 17 }]);
    expect(() => joined("羅 生 門", 0)).toThrow(SearchTextLimitError);
    expect(() => joined("羅 生  門", 1)).toThrow(SearchTextLimitError);
    expect(() => joined("字 ㍻ 書", 2)).toThrow(SearchTextLimitError);
    expect(joined("字 ㍻ 書", 3)("平成書")).toEqual([{ index: 2, end: 5 }]);
  });

  test("does not split changes of width, astral characters or a decomposed kana", () => {
    const find = joined("日 月 ß 羅 生 𠮷 か\u3099 月 影", 10);
    expect(find("s")).toEqual([]);
    expect(find("ss羅生")).toEqual([{ index: 4, end: 9 }]);
    expect(find("生𠮷が月")).toEqual([{ index: 8, end: 17 }]);
    expect(find("月影")).toEqual([{ index: 16, end: 19 }]);
  });

  test("100k regular separators leave space to search the final pages of a book", () => {
    const text = "日 ".repeat(35_000) + "月";
    const layoutBreaks = Array.from({ length: 35_000 }, (_, i) => ({
      start: i * 2 + 1, end: i * 2 + 2,
    }));
    const pages = indexLayoutSearchPages([
      ...[1, 2, 3].map((pageNumber) => ({
        pageId: String(pageNumber), pageNumber, text, layoutBreaks,
      })),
      { pageId: "4", pageNumber: 4, text: "rain bow", layoutBreaks: [{ start: 4, end: 5 }] },
    ]);
    expect(findLayoutSearchMatches(pages, "日月").matches.map((m) => m.pageNumber))
      .toEqual([1, 2, 3]);
    expect(findLayoutSearchMatches(pages, "rainbow").matches).toHaveLength(1);
  });
});
