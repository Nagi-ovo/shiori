import type { ReactNode } from "react";

export type CompactTool = {
  label: string;
  icon: ReactNode;
  run: ((trigger: HTMLButtonElement | null) => void) | undefined;
} & (
  | { kind: "thumbs"; expanded: boolean }
  | { kind: "export"; dirty: boolean }
  | { kind: "home" | "outline" | "browser" | "open" | "find" | "settings" | "close" }
  | { kind: "fit" | "reader" | "undo" | "redo" }
);

type Kind = CompactTool["kind"];

export const COMPACT_TARGET = 44;

// Priority determines which actions fit. The caller supplies reading order,
// so promoting Fit or Reader never swaps the positions of Home and Open.
const priorities: readonly Kind[][] = [
  ["home"],
  ["export"],
  ["find"],
  ["undo", "redo"],
  ["thumbs"],
  ["open"],
  ["fit"],
  ["reader"],
  ["outline"],
  ["browser"],
  ["settings"],
  ["close"],
];

export function compactTools({
  tools,
  width,
  hasTitle,
}: {
  tools: readonly CompactTool[];
  width: number;
  hasTitle: boolean;
}) {
  // The row is inside the padding reserved for insets and window controls.
  // Leave space for the tablet title or a gap between the two groups.
  const gap = hasTitle ? 184 : 16;
  const room = Math.max(width - gap, Math.min(width, 2 * COMPACT_TARGET));
  const capacity = Math.max(1, Math.floor(room / COMPACT_TARGET));
  const available = new Set(tools.map((tool) => tool.kind));
  const shown = new Set<Kind>();
  if (available.size <= capacity) {
    return { inline: tools, menu: [] };
  }

  // Reserve one button for the overflow. History always travels together.
  for (const group of priorities) {
    const present = group.filter((kind) => available.has(kind));
    if (shown.size + present.length < capacity) {
      for (const kind of present) shown.add(kind);
    }
  }
  return {
    inline: tools.filter((tool) => shown.has(tool.kind)),
    menu: tools.filter((tool) => !shown.has(tool.kind)),
  };
}
