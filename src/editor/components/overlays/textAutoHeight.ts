import { useLayoutEffect, type RefObject } from "react";
import {
  CALLOUT_LABEL_PADDING_Y_PT,
  CALLOUT_PAGE_MARGIN_PT,
} from "../../../pdf/model/callout";
import type {
  CalloutOverlay,
  ContentTextOverlay,
  PdfRect,
  TextOverlay,
} from "../../../pdf/model/types";
import {
  TEXT_BOX_CHROME_PX,
  TEXT_DEFAULT_HEIGHT_PT,
  TEXT_LINE_HEIGHT_RATIO,
} from "./overlayConstants";

// Geometry belongs to one draft. A resize, import or reopen supplies a
// different rect even if the PDF annotation has the very same ID. Weak
// keys also let abandoned drafts and deleted documents be collected.
const growing = new WeakSet<PdfRect>();

export function markTextBoxAutoHeight(rect: PdfRect) {
  growing.add(rect);
}

export function finishTextBoxSizing(overlay: TextOverlay) {
  growing.delete(overlay.rect);
}

export function textDraftPatch({
  overlay, text, scale, pageHeightPt,
}: {
  overlay: TextOverlay | ContentTextOverlay | CalloutOverlay;
  text: string;
  scale: number;
  pageHeightPt: number;
}) {
  if (overlay.type !== "text" || !growing.has(overlay.rect)) return { text };
  // Include explicit line breaks in the keystroke itself. Blur or export
  // can run before the next animation frame measures soft wraps.
  const rect = computeTextAutoGrowRect({
    rect: overlay.rect,
    requiredHeightPt: minimumTextHeightPt({ text, fontSize: overlay.fontSize, scale }),
    pageHeightPt,
  });
  if (!rect) return { text };
  markTextBoxAutoHeight(rect);
  return { text, rect };
}

export function defaultTextHeightPt(fontSize: number): number {
  return Math.max(
    TEXT_DEFAULT_HEIGHT_PT,
    Math.ceil(fontSize * TEXT_LINE_HEIGHT_RATIO + TEXT_BOX_CHROME_PX),
  );
}

export function minimumTextHeightPt({
  text,
  fontSize,
  scale,
}: {
  text: string;
  fontSize: number;
  scale: number;
}): number {
  const safeScale = Math.max(0.01, scale);
  const lineCount = Math.max(1, text.split(/\r?\n/).length);
  const chromePt = Math.max(4, TEXT_BOX_CHROME_PX / safeScale);
  return lineCount * fontSize * TEXT_LINE_HEIGHT_RATIO + chromePt;
}

/**
 * Grow a text box downward to fit typed content without leaving the page.
 * Returns null when the current height already fits or cannot grow further.
 */
export function computeTextAutoGrowRect({
  rect,
  requiredHeightPt,
  pageHeightPt,
}: {
  rect: PdfRect;
  requiredHeightPt: number;
  pageHeightPt: number;
}): PdfRect | null {
  if (!Number.isFinite(requiredHeightPt) || requiredHeightPt <= rect.h + 0.5) {
    return null;
  }
  const nextHeight = Math.min(requiredHeightPt, pageHeightPt);
  if (nextHeight <= rect.h) return null;
  const top = rect.y + rect.h;
  const maxY = Math.max(0, pageHeightPt - nextHeight);
  const nextY = Math.max(0, Math.min(maxY, top - nextHeight));
  return { ...rect, y: nextY, h: nextHeight };
}

/**
 * Resize a callout card (grow or shrink) to its text height while keeping the
 * top edge anchored within page margins.
 */
export function computeCalloutAutoHeightRect({
  rect,
  heightPt,
  pageHeightPt,
}: {
  rect: PdfRect;
  heightPt: number;
  pageHeightPt: number;
}): PdfRect | null {
  const next = Math.max(24, heightPt);
  if (Math.abs(rect.h - next) < 0.5) return null;
  const maxY = Math.max(
    CALLOUT_PAGE_MARGIN_PT,
    pageHeightPt - CALLOUT_PAGE_MARGIN_PT - next,
  );
  const y = Math.min(
    maxY,
    Math.max(CALLOUT_PAGE_MARGIN_PT, rect.y + rect.h - next),
  );
  return { ...rect, y, h: next };
}

/**
 * Measure live textarea content height while editing callouts and auto-sized
 * text boxes so wrapping and newlines stay visible on canvas and in export.
 */
export function useOverlayAutoHeight({
  overlay,
  editing,
  scale,
  widthPx,
  fontShorthand,
  textareaRef,
  onCalloutAutoHeight,
  onTextAutoHeight,
}: {
  overlay: TextOverlay | ContentTextOverlay | CalloutOverlay;
  editing: boolean;
  scale: number;
  widthPx: number;
  fontShorthand: string;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  onCalloutAutoHeight?: (heightPt: number) => void;
  onTextAutoHeight?: (heightPt: number) => void;
}): void {
  const overlayType = overlay.type;
  const overlayText = overlay.text;
  const overlayFontSize = overlay.fontSize;
  const overlayHeightPt = overlay.rect.h;
  const canGrowText =
    overlayType === "text" && Boolean(onTextAutoHeight) && growing.has(overlay.rect);
  const canSizeCallout = overlayType === "callout" && Boolean(onCalloutAutoHeight);

  useLayoutEffect(() => {
    if (!editing || (!canSizeCallout && !canGrowText)) return;
    // rAF-deferred: measuring + updating state directly in the effect trips
    // both impure-read and cascading-render rules.
    const frame = window.requestAnimationFrame(() => {
      const textarea = textareaRef.current;
      if (!textarea) return;
      const previous = textarea.style.height;
      textarea.style.height = "0px";
      const contentPx = textarea.scrollHeight;
      textarea.style.height = previous;
      const safeScale = Math.max(0.01, scale);
      if (canSizeCallout) {
        if (!Number.isFinite(contentPx) || contentPx <= 0) return;
        onCalloutAutoHeight?.(
          contentPx / safeScale + CALLOUT_LABEL_PADDING_Y_PT * 2,
        );
        return;
      }
      const domPt =
        Number.isFinite(contentPx) && contentPx > 0
          ? (contentPx + TEXT_BOX_CHROME_PX) / safeScale
          : 0;
      const minPt = minimumTextHeightPt({
        text: overlayText,
        fontSize: overlayFontSize,
        scale,
      });
      const requiredPt = Math.max(domPt, minPt);
      if (requiredPt > overlayHeightPt + 0.5) {
        onTextAutoHeight?.(requiredPt);
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [
    canSizeCallout,
    canGrowText,
    editing,
    onCalloutAutoHeight,
    onTextAutoHeight,
    overlayText,
    overlayFontSize,
    overlayHeightPt,
    widthPx,
    scale,
    fontShorthand,
    textareaRef,
  ]);
}
