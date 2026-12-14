import { describe, expect, test } from "bun:test";
import { parsePageRange, selectPagesForExport, type ExportRange } from "./pageRanges";

describe("export page range parsing", () => {
  test("includes both endpoints, deduplicates and follows document order", () => {
    expect(parsePageRange("3, 1–2, 2, 8—7，10", 10)).toEqual({
      kind: "valid", numbers: [1, 2, 3, 7, 8, 10],
    });
    expect(parsePageRange(" ０８ － ６、 1 , ３−４，４ ‑ ５ ", 8)).toEqual({
      kind: "valid", numbers: [1, 3, 4, 5, 6, 7, 8],
    });
    expect(parsePageRange("01-01", 1)).toEqual({ kind: "valid", numbers: [1] });
  });

  test("blank is distinct from a malformed or incomplete list", () => {
    expect(parsePageRange("  ", 10)).toEqual({ kind: "empty" });
    for (const input of ["x", "2-", "-1", "+3", "1.5", "1-2-3", "3 4", "²", "Ⅲ", "1e1"]) {
      expect(parsePageRange(input, 10)).toEqual({ kind: "invalid", entry: input });
    }
    for (const input of ["1,", "1, ,3", ",1", "2，，4"]) {
      expect(parsePageRange(input, 10)).toEqual({ kind: "invalid", entry: "" });
    }
    expect(parsePageRange("2, x-4, 5-4", 6)).toEqual({ kind: "invalid", entry: "x-4" });
  });

  test("never clamps an endpoint or drops just the bad part", () => {
    for (const number of ["0", "11", "900", "9".repeat(400)]) {
      for (const input of [number, `1, ${number}, 5`, `3-${number}`, `${number}-4`]) {
        expect(parsePageRange(input, 10)).toEqual({ kind: "outside", page: number });
      }
    }
    expect(parsePageRange("1", 0)).toEqual({ kind: "outside", page: "1" });
  });

  test("selects pages from the reordered model or rejects the whole custom request", () => {
    const pageA = { id: "page-a", sourceIndex: 0 };
    const pageB = { id: "page-b", sourceIndex: 1 };
    const pageC = { id: "page-c", sourceIndex: 2 };
    const pages = [pageC, pageA, pageB];
    const selected = (range: ExportRange, customRange = "") =>
      selectPagesForExport({ range, pages, currentIdx: 2, customRange }).pages;
    expect(selected("all", "900")).toEqual(pages);
    expect(selected("current", "900")).toEqual([pageA]);
    expect(selected("range", "3,1")).toEqual([pageC, pageB]);
    for (const input of ["", "1, 4", "0-2", "2, x, 3", "1-3,"]) {
      expect(selected("range", input)).toEqual([]);
    }
  });
});
