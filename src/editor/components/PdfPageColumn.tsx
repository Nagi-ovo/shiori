import { Component, type ReactNode, type RefObject } from "react";
import type { CanvasSizingLayout } from "./pdfPageLayout";

type Props = {
  layout: CanvasSizingLayout;
  scroller: RefObject<HTMLElement | null>;
  children: ReactNode;
};

/**
 * A shorter column can clamp scrollTop before Canvas's layout effect runs.
 * Read it on the committed tree immediately before React changes the height.
 * A scroll listener can miss the latest position, and a render can be abandoned.
 */
export class PdfPageColumn extends Component<Props, unknown, number | null> {
  scrollTopBeforeShrink: number | null = null;

  getSnapshotBeforeUpdate(previous: Props): number | null {
    const { layout, scroller } = this.props;
    if (layout.docKey !== previous.layout.docKey || layout.totalHeight >= previous.layout.totalHeight) {
      return null;
    }
    return scroller.current?.scrollTop ?? null;
  }

  componentDidUpdate(_previous: Props, _state: unknown, top?: number | null) {
    // Child layout effects run before the parent's landing. Clear the snapshot
    // on other updates so a future fit cannot replay a previous position.
    this.scrollTopBeforeShrink = top ?? null;
  }

  render() {
    const { layout, children } = this.props;
    return (
      <div
        style={{
          position: "relative",
          height: layout.totalHeight,
          // Allow horizontal scrolling when the widest page exceeds the view.
          width: Math.max(0, Math.ceil(layout.contentWidth)),
          minWidth: "100%",
        }}
      >
        {children}
      </div>
    );
  }
}
