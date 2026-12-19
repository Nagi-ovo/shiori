import {
  displayRectToPdf,
  displayToPdf,
  rotatedSize,
} from "../../../pdf/geometry/coords";
import { compactInkPath } from "../../../pdf/geometry/simplifyPath";
import type {
  InkOverlay,
  ImageOverlay,
  NoteOverlay,
  PageModel,
  PdfRect,
  RectOverlay,
  StampOverlay,
  TextOverlay,
  ToolId,
} from "../../../pdf/model/types";
import {
  createNoteOverlay,
  NOTE_DEFAULT_HEIGHT_PT,
  NOTE_DEFAULT_WIDTH_PT,
} from "../../../pdf/model/note";
import type { SavedSignature } from "../../../storage/signatures";
import { signatureToOverlay } from "../../../storage/signatures";
import type { AnnotationDefaults, Store } from "../../store/store";
import type { DisplayRect } from "../../textSelection/highlightRects";
import { keyboardPlacement, type PlacementSize } from "./keyboardPlacement";
import type { DragState } from "../../overlays/dragState";
import {
  RECT_KEYBOARD_HEIGHT_PT,
  RECT_KEYBOARD_WIDTH_PT,
  STAMP_DEFAULT_SIZE_PT,
  STAMP_MIN_SIZE_PT,
  TEXT_DEFAULT_WIDTH_PT,
} from "./overlayConstants";
import { defaultTextHeightPt, markTextBoxAutoHeight } from "./textAutoHeight";

type CreationDrag = Extract<
  DragState,
  { kind: "ink" | "rect" | "highlight" | "stamp" | "note" | "text" | "signature" }
>;
type CreatedOverlay =
  | InkOverlay
  | ImageOverlay
  | StampOverlay
  | RectOverlay
  | NoteOverlay
  | TextOverlay;

export type OverlayCreationResult =
  | { kind: "none" }
  | { kind: "highlight"; rect: PdfRect }
  | {
      kind: "overlay";
      overlay: CreatedOverlay;
      edit: boolean;
      focus: boolean;
      clearEditingFirst: boolean;
    };

export function isCreationDrag(drag: DragState): drag is CreationDrag {
  return (
    drag.kind === "ink" ||
    drag.kind === "rect" ||
    drag.kind === "highlight" ||
    drag.kind === "stamp" ||
    drag.kind === "signature" ||
    drag.kind === "note" ||
    drag.kind === "text"
  );
}

type CreationContext = {
  page: PageModel;
  scale: number;
  annotDefaults: AnnotationDefaults;
  textDefaults: Store["textDefaults"];
  activeSignature: SavedSignature | null;
  makeId: () => string;
};

type BoxTool = Exclude<CreationDrag["kind"], "ink" | "highlight">;
type Mark =
  | { kind: Exclude<BoxTool, "signature"> }
  | { kind: "signature"; signature: SavedSignature };

function armedMark({ kind, activeSignature }: {
  kind: BoxTool;
  activeSignature: SavedSignature | null;
}): Mark | null {
  if (kind !== "signature") return { kind };
  return activeSignature ? { kind, signature: activeSignature } : null;
}

function defaultSize({ mark, scale, page, textDefaults }: {
  mark: Mark;
  scale: number;
  page: PageModel;
  textDefaults: Store["textDefaults"];
}): PlacementSize {
  switch (mark.kind) {
    case "rect":
      return {
        w: RECT_KEYBOARD_WIDTH_PT * scale,
        h: RECT_KEYBOARD_HEIGHT_PT * scale,
        fit: "uniform",
        minWidth: 48,
      };
    case "stamp": {
      const side = STAMP_DEFAULT_SIZE_PT * scale;
      return { w: side, h: side, fit: "fixed" };
    }
    case "text": {
      const heightPt = defaultTextHeightPt(textDefaults.fontSize);
      const { width, height } = rotatedSize(
        TEXT_DEFAULT_WIDTH_PT,
        heightPt,
        page.rotation,
      );
      const size = { w: width * scale, h: height * scale };
      return page.rotation === 90 || page.rotation === 270
        ? { ...size, fit: "height", minHeight: 100 }
        : { ...size, fit: "width", minWidth: 100 };
    }
    case "note": {
      const { width, height } = rotatedSize(
        NOTE_DEFAULT_WIDTH_PT, NOTE_DEFAULT_HEIGHT_PT, page.rotation,
      );
      return { w: width * scale, h: height * scale, fit: "fixed" };
    }
    case "signature": {
      const w = 180;
      const h = w / Math.max(1, mark.signature.aspectRatio);
      return { w, h, fit: "uniform", minWidth: 96 };
    }
  }
}

type KeyboardCreation =
  | Exclude<OverlayCreationResult, { kind: "highlight" }>
  | { kind: "unavailable" };

export function createKeyboardOverlay({
  tool, scroller, ...context
}: CreationContext & {
  tool: ToolId;
  scroller: HTMLElement | null;
}): KeyboardCreation {
  if (
    tool !== "rect" && tool !== "text" && tool !== "note" &&
    tool !== "stamp" && tool !== "signature"
  ) return { kind: "none" };
  const { page, scale, activeSignature } = context;
  const mark = armedMark({ kind: tool, activeSignature });
  if (!mark) return { kind: "none" };

  const box = keyboardPlacement({
    scroller,
    page,
    scale,
    size: defaultSize({ mark, page, scale, textDefaults: context.textDefaults }),
  });
  if (!box) return { kind: "unavailable" };
  return createMark({
    mark,
    box,
    context,
    sizing: "default",
  });
}

export function finishCreationDrag({
  drag,
  ...context
}: CreationContext & { drag: CreationDrag }): OverlayCreationResult {
  const { page, scale, annotDefaults, activeSignature, makeId } = context;
  if (drag.kind === "ink") {
    if (drag.points.length <= 1) return { kind: "none" };
    const pathPdf = drag.points.map((point) =>
      displayToPdf(point, page.widthPt, page.heightPt, page.rotation, scale),
    );
    // Drop sub-perceptual points and trim coordinate precision before the
    // stroke enters the model — pointermove captures far more points than the
    // shape needs, and they otherwise dominate draft/export size.
    const compactPath = compactInkPath(pathPdf);
    return overlayResult({
      type: "ink",
      id: makeId(),
      pageId: page.id,
      paths: [compactPath],
      color: annotDefaults.inkColor,
      width: annotDefaults.inkWidth,
    });
  }

  const box = creationDisplayRect(drag);
  if (drag.kind === "highlight") {
    if (box.w < 4 || box.h < 4) return { kind: "none" };
    return {
      kind: "highlight",
      rect: displayRectToPdf(box, page.widthPt, page.heightPt, page.rotation, scale),
    };
  }

  const mark = armedMark({ kind: drag.kind, activeSignature });
  if (!mark) return { kind: "none" };
  const minSize = mark.kind === "stamp" ? STAMP_MIN_SIZE_PT * scale : 8;
  if (box.w >= minSize && box.h >= minSize) {
    return createMark({ mark, box, context, sizing: "dragged" });
  }
  // A stray click with the rectangle tool must leave no mark.
  if (mark.kind === "rect") return { kind: "none" };
  const { w, h } = defaultSize({ mark, page, scale, textDefaults: context.textDefaults });
  const centered = mark.kind === "stamp" || mark.kind === "signature";
  const x = centered ? drag.startX - w / 2 : drag.startX;
  const y = centered ? drag.startY - h / 2 : drag.startY;
  return createMark({
    mark,
    box: { x, y, w, h },
    context,
    sizing: "default",
  });
}

function createMark({ mark, box, context, sizing }: {
  mark: Mark;
  box: DisplayRect;
  context: CreationContext;
  sizing: "default" | "dragged";
}) {
  const { page, scale, annotDefaults, textDefaults, makeId } = context;
  const rect = displayRectToPdf(box, page.widthPt, page.heightPt, page.rotation, scale);
  switch (mark.kind) {
    case "rect":
      return overlayResult(createRectOverlay(makeId(), page.id, rect, annotDefaults));
    case "stamp":
      return overlayResult(createStampOverlay(makeId(), page.id, rect, annotDefaults));
    case "signature":
      return overlayResult(signatureToOverlay(mark.signature, rect, page.id, makeId));
    case "note":
      return overlayResult(
        createNoteOverlay({
          id: makeId(), pageId: page.id, rect, color: annotDefaults.noteColor,
        }),
        { edit: true, focus: sizing === "default" },
      );
    case "text":
      if (sizing === "default") {
        // A tap anchors the corner. At high zoom the rest of the default
        // box may run off the sheet, where even its first line is lost.
        rect.w = Math.min(rect.w, page.widthPt);
        rect.h = Math.min(rect.h, page.heightPt);
        rect.x = Math.max(0, Math.min(rect.x, page.widthPt - rect.w));
        rect.y = Math.max(0, Math.min(rect.y, page.heightPt - rect.h));
        markTextBoxAutoHeight(rect);
      }
      return overlayResult(
        createTextOverlay(makeId(), page.id, rect, textDefaults),
        { edit: true, focus: true, clearEditingFirst: true },
      );
  }
}

function creationDisplayRect(
  drag: Exclude<CreationDrag, { kind: "ink" }>,
): { x: number; y: number; w: number; h: number } {
  const x = Math.min(drag.startX, drag.curX);
  const y = Math.min(drag.startY, drag.curY);
  const w = Math.abs(drag.curX - drag.startX);
  const h = Math.abs(drag.curY - drag.startY);
  return { x, y, w, h };
}

function createStampOverlay(
  id: string,
  pageId: string,
  rect: PdfRect,
  annotDefaults: AnnotationDefaults,
): StampOverlay {
  return {
    type: "stamp",
    id,
    pageId,
    kind: annotDefaults.stampKind,
    rect,
    color: annotDefaults.stampColor,
    strokeWidth: annotDefaults.stampStrokeWidth,
  };
}

function createRectOverlay(
  id: string,
  pageId: string,
  rect: PdfRect,
  annotDefaults: AnnotationDefaults,
): RectOverlay {
  return {
    type: "rect",
    id,
    pageId,
    rect,
    color: annotDefaults.rectColor,
    strokeWidth: annotDefaults.rectStrokeWidth,
    fill: annotDefaults.rectFill,
  };
}

function createTextOverlay(
  id: string,
  pageId: string,
  rect: PdfRect,
  textDefaults: Store["textDefaults"],
): TextOverlay {
  return {
    type: "text",
    id,
    pageId,
    rect,
    text: "",
    fontSize: textDefaults.fontSize,
    color: textDefaults.color,
    bold: textDefaults.bold,
    italic: textDefaults.italic,
    align: textDefaults.align,
    fontFamily: textDefaults.fontFamily,
  };
}

function overlayResult(
  overlay: CreatedOverlay,
  options: Partial<
    Pick<
      Extract<OverlayCreationResult, { kind: "overlay" }>,
      "edit" | "focus" | "clearEditingFirst"
    >
  > = {},
): Extract<OverlayCreationResult, { kind: "overlay" }> {
  return {
    kind: "overlay",
    overlay,
    edit: options.edit ?? false,
    focus: options.focus ?? false,
    clearEditingFirst: options.clearEditingFirst ?? false,
  };
}
