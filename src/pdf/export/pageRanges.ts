export type ExportRange = "all" | "current" | "range";

export type ParsedPageRange =
  | { kind: "empty" }
  | { kind: "invalid"; entry: string }
  | { kind: "outside"; page: string }
  | { kind: "valid"; numbers: number[] };

export type ExportSelection =
  | { kind: "all" | "current" }
  | { kind: "range"; value: string; result: ParsedPageRange };

export function selectPagesForExport<T>({
  range,
  pages,
  currentIdx,
  customRange,
}: {
  range: ExportRange;
  pages: T[];
  currentIdx: number;
  customRange: string;
}): ExportSelection & { pages: T[] } {
  if (range === "all") return { kind: range, pages };
  if (range === "current") {
    const page = pages[currentIdx - 1];
    return { kind: range, pages: page === undefined ? [] : [page] };
  }
  const result = parsePageRange(customRange, pages.length);
  const selected = result.kind === "valid" ? new Set(result.numbers) : null;
  return {
    kind: range,
    value: customRange,
    result,
    pages: selected ? pages.filter((_, i) => selected.has(i + 1)) : [],
  };
}

// Page numbers refer to the current document order. A typo must invalidate
// the entire request, including any pages already parsed before the typo.
export function parsePageRange(input: string, total: number): ParsedPageRange {
  if (!input.trim()) return { kind: "empty" };
  const numbers = new Set<number>();
  for (const chunk of input.split(/[,，、]/u)) {
    const entry = chunk.trim();
    // Accept digits from CJK keyboards without turning superscripts or
    // circled list markers into ordinary page numbers.
    const normalized = entry.replace(/[０-９]/gu, (digit) => digit.normalize("NFKC"));
    const match = /^(\d+)(?:\s*[-‐‑–—−－〜～]\s*(\d+))?$/u.exec(normalized);
    const first = match?.[1];
    if (!first) return { kind: "invalid", entry };
    const last = match?.[2] ?? first;
    const a = Number(first);
    const b = Number(last);
    if (a < 1 || a > total) return { kind: "outside", page: first };
    if (b < 1 || b > total) return { kind: "outside", page: last };
    for (let i = Math.min(a, b); i <= Math.max(a, b); i++) numbers.add(i);
  }
  return { kind: "valid", numbers: [...numbers].sort((a, b) => a - b) };
}
