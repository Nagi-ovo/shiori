import type { VerticalBox } from "../floatingInspectorLayout";

/** Move only a previously visible line that the notice just clipped.
 * A late preview must leave a reader who has scrolled away in peace. */
export function noticeScroll({ edit, viewport, growth }: {
  edit: VerticalBox;
  viewport: VerticalBox;
  growth: number;
}): number {
  const clipped = edit.bottom - viewport.bottom;
  if (clipped <= 0 || clipped > growth) return 0;
  const room = edit.top - viewport.top;
  if (room < clipped) return 0;
  return Math.min(room, clipped + 8);
}
