import { useId, useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { T } from "../../design/tokens";
import { Radio, Section, type RadioOption } from "./ui";
import type { ExportRange, ExportSelection, ParsedPageRange } from "../../pdf/export/pageRanges";

// The export dialog's Pages section: all pages, the current page, or a typed
// custom range.

export function ExportPagesSection({
  selection,
  onRangeChange,
  onCustomRangeChange,
  pageCount,
  currentPage,
}: {
  selection: ExportSelection;
  onRangeChange: (range: ExportRange) => void;
  onCustomRangeChange: (customRange: string) => void;
  pageCount: number;
  currentPage: number;
}) {
  const { t } = useTranslation();
  const range = selection.kind;
  const rangeOpts: RadioOption<ExportRange>[] = [
    {
      v: "all",
      label: t("export.range.all"),
      hint: t("export.range.allHint", { count: pageCount }),
    },
    {
      v: "current",
      label: t("export.range.current"),
      hint: t("export.range.currentHint", { page: currentPage }),
    },
    {
      v: "range",
      label: t("export.range.custom"),
    },
  ];
  return (
    <Section label={t("export.sections.pages")}>
      <Radio
        label={t("export.sections.pages")}
        options={rangeOpts}
        value={range}
        onChange={onRangeChange}
      />
      {selection.kind === "range" && (
        <CustomRange
          value={selection.value}
          onChange={onCustomRangeChange}
          result={selection.result}
          pageCount={pageCount}
        />
      )}
      {range !== "all" ? (
        <div
          style={{
            marginTop: 8,
            color: T.dim,
            font: `12.5px/1.45 ${T.sans}`,
          }}
        >
          {t("export.range.attachmentsOmitted")}
        </div>
      ) : null}
    </Section>
  );
}

function pageSpans(numbers: readonly number[]): string {
  const spans: string[] = [];
  let first: number | undefined;
  for (const [index, page] of numbers.entries()) {
    first ??= page;
    if (numbers[index + 1] === page + 1) continue;
    spans.push(first === page ? String(page) : `${first}–${page}`);
    first = undefined;
  }
  return spans.join(", ");
}

function shortEntry(value: string): string {
  return value.length <= 36 ? value : `${value.slice(0, 35)}…`;
}

function CustomRange({
  value,
  onChange,
  result,
  pageCount,
}: {
  value: string;
  onChange: (value: string) => void;
  result: ParsedPageRange;
  pageCount: number;
}) {
  const { t } = useTranslation();
  const hintId = useId();
  const input = useRef<HTMLInputElement>(null);
  // Leave focus on the radio until the reader chooses to type. Then
  // reveal the field and its feedback together, even in a short window.
  useLayoutEffect(() => {
    const field = input.current;
    if (!field) return;
    const target = field === document.activeElement ? field.parentElement : field;
    target?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [value]);

  const invalid = result.kind === "invalid" || result.kind === "outside";
  const example = pageCount >= 7 ? "1–4, 7" : pageCount >= 3 ? "1, 3" : "1";
  const hint = () => {
    switch (result.kind) {
      case "empty":
        return t("export.range.enter", { count: pageCount });
      case "invalid":
        return result.entry
          ? t("export.range.invalid", { entry: shortEntry(result.entry) })
          : t("export.range.missing");
      case "outside":
        return t("export.range.outside", { page: shortEntry(result.page), count: pageCount });
      case "valid":
        return t("export.range.selected", {
          count: result.numbers.length,
          pages: pageSpans(result.numbers),
        });
      default: {
        const _exhaustive: never = result;
        return _exhaustive;
      }
    }
  };
  return (
    <div
      onFocus={(event) => event.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest" })}
      style={{ marginTop: 8, scrollMarginBlock: 5 }}
    >
      <input
        ref={input}
        type="text"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        aria-label={t("export.range.custom")}
        aria-describedby={hintId}
        aria-invalid={invalid || undefined}
        placeholder={t("export.range.customPlaceholder", { example })}
        style={{
          display: "block",
          width: "100%",
          boxSizing: "border-box",
          padding: "8px 12px",
          borderRadius: 4,
          border: `1px solid ${invalid ? "#c78378" : T.rule}`,
          background: T.surface,
          font: `500 13px/1 ${T.mono}`,
          color: T.ink,
        }}
      />
      <div
        id={hintId}
        aria-live="polite"
        aria-atomic="true"
        style={{
          marginTop: 6,
          font: `13px/1.45 ${T.sans}`,
          overflowWrap: "anywhere",
          color: invalid ? "#7a2418" : T.ink2,
          background: invalid ? "#f7e2de" : undefined,
          padding: invalid ? "5px 8px" : 0,
          borderRadius: 4,
        }}
      >
        {hint()}
      </div>
    </div>
  );
}
