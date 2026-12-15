import type { ReactNode } from "react";
import { Fragment } from "react";
import { T } from "../../design/tokens";
import type { SupportedLanguage } from "../../i18n/languages";
import { parseMarkdown, type MarkdownBlock } from "./markdownBlocks";
import { joinWrapped } from "../../release/changelogSyntax";

// Shared lightweight Markdown renderer for user-facing prose: the in-app
// changelog (ChangelogModal) and the update notification (UpdateModal) both use
// it so they read identically — natural typography on the surface, not a stiff
// boxed text dump. Supports #/##/### headings, `-` lists, paragraphs, fenced
// code, `>` quotes, GFM tables, and inline `code` / **bold** / *italic* /
// [links](url).

export function MarkdownView({
  markdown,
  language,
}: {
  markdown: string;
  language?: SupportedLanguage;
}) {
  return (
    <div className="shioriReleaseNotes" lang={language}>
      {parseMarkdown(markdown).map(renderBlock)}
    </div>
  );
}

function renderBlock(block: MarkdownBlock, key: number): ReactNode {
  if (block.kind === "heading" && block.level === 2) {
    return (
      <div
        key={key}
        style={{
          display: "flex",
          alignItems: "baseline",
          justifyContent: "space-between",
          gap: 16,
          // `key` is the block index and the level-1 title is already
          // dropped, so the newest release is index 0 and must not push
          // itself off the top of the modal.
          margin: key === 0 ? "0 0 4px" : "38px 0 4px",
          paddingBottom: 10,
          borderBottom: `1px solid ${T.rule}`,
        }}
      >
        <h2
          style={{
            font: T.title,
            color: T.ink,
            fontVariantNumeric: "tabular-nums",
            margin: 0,
          }}
        >
          {renderInline(block.text)}
        </h2>
        {block.aside && (
          <span
            style={{
              font: T.label,
              color: T.accentText,
              textAlign: "right",
              // Shrinks before the version does; a long English codename
              // wraps rather than shoving the number out of the row.
              flex: "0 1 auto",
              minWidth: 0,
            }}
          >
            {block.aside}
          </span>
        )}
      </div>
    );
  }
  if (block.kind === "heading") {
    if (block.level === 1) {
      return (
        <h1
          key={key}
          style={{
            font: T.title,
            color: T.ink,
            margin: "0 0 18px",
          }}
        >
          {renderInline(block.text)}
        </h1>
      );
    }
    return (
      <h3
        key={key}
        style={{
          font: T.section,
          color: T.ink,
          margin: "24px 0 12px",
        }}
      >
        {renderInline(block.text)}
      </h3>
    );
  }
  // No bullet glyphs: every changelog entry already opens with a bold
  // lead, which separates the items better than a column of discs. What
  // the old version lacked was air — six entries at an 8px gap read as
  // one wall of bold. The rest of each entry drops to ink2 so the lead
  // is what the eye lands on.
  if (block.kind === "list") {
    return (
      <ul
        key={key}
        style={{ margin: "0 0 4px", padding: 0, listStyle: "none" }}
      >
        {block.items.map((item, i) => (
          <li key={i} style={{ margin: "0 0 15px", color: T.ink2 }}>
            {renderInline(item)}
          </li>
        ))}
      </ul>
    );
  }
  if (block.kind === "quote") {
    return (
      <blockquote
        key={key}
        style={{
          margin: "0 0 16px",
          paddingLeft: 12,
          borderLeft: `2px solid ${T.rule}`,
          color: T.dim,
          // Not italic: CJK has no true italic, so the browser
          // synthesises a slant and a four-character codename comes out
          // visibly skewed. Weight and colour carry the distinction.
          font: T.hint,
        }}
      >
        {renderInline(block.lines.reduce(joinWrapped, ""))}
      </blockquote>
    );
  }
  if (block.kind === "code") {
    return (
      <pre
        key={key}
        style={{
          overflowX: "auto",
          background: T.tint,
          border: `1px solid ${T.rule}`,
          borderRadius: 4,
          padding: 10,
          font: `12px/1.5 ${T.mono}`,
        }}
      >
        {block.text}
      </pre>
    );
  }
  if (block.kind === "table") {
    // A measurement table (before / after): hairline rows, figures in
    // tabular numerals so a column of milliseconds lines up digit by digit.
    // Scrolls sideways inside the modal rather than widening it.
    const cellAlign = (column: number) => block.align[column] ?? "left";
    return (
      <div key={key} style={{ overflowX: "auto", margin: "-4px 0 18px" }}>
        <table
          style={{
            borderCollapse: "collapse",
            minWidth: "100%",
            font: `13px/1.45 ${T.sans}`,
            fontVariantNumeric: "tabular-nums",
            color: T.ink2,
          }}
        >
          <thead>
            <tr>
              {block.header.map((cell, column) => (
                <th
                  key={column}
                  style={{
                    textAlign: cellAlign(column),
                    font: T.section,
                    color: T.ink2,
                    padding: "0 0 6px",
                    paddingLeft: column === 0 ? 0 : 16,
                    borderBottom: `1px solid ${T.rule}`,
                    whiteSpace: "nowrap",
                  }}
                >
                  {renderInline(cell)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {block.rows.map((row, i) => (
              <tr key={i}>
                {block.header.map((_, column) => (
                  <td
                    key={column}
                    style={{
                      textAlign: cellAlign(column),
                      padding: "7px 0",
                      paddingLeft: column === 0 ? 0 : 16,
                      borderBottom: `1px solid ${T.rule}`,
                      color: column === 0 ? T.ink2 : T.ink,
                      whiteSpace: column === 0 ? "normal" : "nowrap",
                      verticalAlign: "baseline",
                    }}
                  >
                    {renderInline(row[column] ?? "")}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  return (
    <p key={key} style={{ margin: "0 0 12px" }}>
      {renderInline(block.lines.reduce(joinWrapped, ""))}
    </p>
  );
}

function renderInline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  const pattern =
    /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|\[[^\]]+\]\([^)]+\))/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  while ((match = pattern.exec(text))) {
    if (match.index > last) out.push(text.slice(last, match.index));
    out.push(renderToken({ token: match[0], key }));
    key += 1;
    last = match.index + match[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function renderToken({ token, key }: { token: string; key: number }): ReactNode {
  if (token.startsWith("`")) {
    return (
      <code
        key={key}
        style={{
          font: `12px/1 ${T.mono}`,
          background: T.tint,
          border: `1px solid ${T.rule}`,
          borderRadius: 3,
          padding: "1px 4px",
        }}
      >
        {token.slice(1, -1)}
      </code>
    );
  }
  if (token.startsWith("**"))
    return (
      // Explicit ink: list items render at ink2 so the bold lead is the
      // landing point, and an inherited colour would flatten that back out.
      <strong key={key} style={{ color: T.ink, fontWeight: 600 }}>
        {renderInline(token.slice(2, -2))}
      </strong>
    );
  if (token.startsWith("*")) return <em key={key}>{renderInline(token.slice(1, -1))}</em>;

  const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
  if (link?.[1] && link[2]) {
    const href = link[2].trim();
    // These notes are fetched remotely, so an href is attacker-influenced. Allow
    // only http(s)/mailto; a javascript:/file:/custom-scheme link would be an
    // injection vector in this privileged webview. Unsafe links degrade to plain
    // text (the label renders, the href is dropped).
    const isHttp = /^https?:\/\//i.test(href);
    const isSafe = isHttp || /^mailto:/i.test(href);
    if (isSafe) {
      return (
        <a
          key={key}
          href={href}
          target={isHttp ? "_blank" : undefined}
          rel={isHttp ? "noreferrer" : undefined}
          style={{ color: T.ink, textDecoration: "underline" }}
        >
          {renderInline(link[1])}
        </a>
      );
    }
    return <Fragment key={key}>{renderInline(link[1])}</Fragment>;
  }
  return <Fragment key={key}>{token}</Fragment>;
}
