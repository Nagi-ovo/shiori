import {
  PDFArray, PDFDict, PDFHexString, PDFName, PDFNumber, PDFOperator, PDFOperatorNames,
  beginMarkedContent, beginText, endMarkedContent, endText, fill, lineTo, moveText,
  moveTo, rectangle, rgb, setFillingColor, setFontAndSize, setLineWidth, setStrokingColor,
  showText, stroke, type PDFFont, type PDFRef,
} from "pdf-lib";
import { lookup, rgbColor } from "../import/pdfjsValues";
import { pickPathFont, type FontSet } from "../export/exportFonts";
import { encodesText, measureTextWidth, usesPathFont, wrapText } from "../export/textWrap";
import { drawPathText, pathTextLostChars, type PathTextFont } from "../export/vectorText";
import { FormExportError } from "./model";
import type { ChoiceWidget, TextWidget } from "./readFields";

const key = PDFName.of;
type LabelledWidget = TextWidget | ChoiceWidget;

function color(characteristics: PDFDict | undefined, name: string) {
  const components = rgbColor(characteristics?.lookup(key(name)), null);
  if (!components) return;
  const [r = 0, g = 0, b = 0] = components;
  return rgb(r / 255, g / 255, b / 255);
}

// A new appearance replaces the entire old one. Keep transparent boxes
// transparent so that rules and shading drawn on the page remain visible.
function drawBox({ dict, control }: LabelledWidget, ops: PDFOperator[]): number {
  const { w, h } = control.rect;
  const mk = lookup(dict, "MK", PDFDict);
  const background = color(mk, "BG");
  if (background) ops.push(setFillingColor(background), rectangle(0, 0, w, h), fill());
  const border = color(mk, "BC");
  if (!border) return 0;
  const style = lookup(dict, "BS", PDFDict);
  const width = style?.lookup(key("W")) ?? lookup(dict, "Border", PDFArray)?.lookup(2);
  const size = width instanceof PDFNumber ? width.asNumber() : 1;
  if (!(size > 0 && size < Math.min(w, h) / 2)) return 0;
  ops.push(setStrokingColor(border), setLineWidth(size));
  if (style?.lookup(key("S")) === key("U")) {
    ops.push(moveTo(0, size / 2), lineTo(w, size / 2), stroke());
    return 0;
  }
  ops.push(rectangle(size / 2, size / 2, w - size, h - size), stroke());
  return size;
}

type Layout = {
  control: LabelledWidget["control"];
  font: PDFFont;
  path: PathTextFont | null;
  value: string;
  inset: number;
};

function fit({ control, value, font, path, inset }: Layout) {
  const width = control.rect.w - inset * 2;
  const height = control.rect.h - inset * 2;
  let size = Math.min(control.fontSize, height / 1.15);
  // Wrap at the preferred size first, then shrink enough for *all* lines.
  // Never silently crop a value when preparing an irreversible print copy.
  const lines = control.multiline ? wrapText(value, font, size, width, path, "unencodable") : [value];
  const widths = lines.map(line => measureTextWidth(font, line, 1, path, "unencodable"));
  const widest = widths.reduce((a, b) => Math.max(a, b), 0);
  if (widest > 0) size = Math.min(size, width / widest);
  size = Math.min(size, height / (1.2 * lines.length));
  if (!(size >= Math.min(3, control.fontSize))) throw new FormExportError("overflow");
  const align = control.align === "center" ? 0.5 : control.align === "right" ? 1 : 0;
  const top = control.multiline ? control.rect.h - inset - size : (control.rect.h - size * 0.7) / 2;
  return lines.map((line, index) => ({
    line, size, x: inset + (width - (widths[index] ?? 0) * size) * align,
    y: top - index * size * 1.2,
  }));
}

export function textAppearance(input: {
  widget: LabelledWidget;
  font: PDFFont;
  fonts: FontSet;
  value: string;
}): PDFRef {
  const { widget, font, fonts, value } = input;
  const { control, dict } = widget;
  const { w, h } = control.rect;
  const ctx = dict.context;
  const ops: PDFOperator[] = [];
  const border = drawBox(widget, ops);
  const inset = Math.min(1.5 + border, w / 5, h / 8);
  const path = pickPathFont(value, fonts);
  ops.push(beginMarkedContent("Tx"), setFillingColor(rgb(0, 0, 0)));
  if (value) {
    for (const { line, x, y, size } of fit({ control, font, path, value, inset })) {
      if (!line) continue;
      if (usesPathFont(font, line, path, "unencodable")) {
        if (pathTextLostChars(path, line)) throw new FormExportError("font");
        // A flattened CJK appearance has no field value left to copy. Keep
        // its logical text alongside the PDFKit-compatible outlines.
        const properties = ctx.obj({ ActualText: PDFHexString.fromText(line) });
        ops.push(PDFOperator.of(PDFOperatorNames.BeginMarkedContentSequence, [key("Span"), properties.toString()]));
        for (const op of drawPathText(path, line, x, y, size, [0, 0, 0], false)) ops.push(op);
        ops.push(endMarkedContent());
      } else {
        if (!encodesText(font, line)) throw new FormExportError("font");
        ops.push(beginText(), setFontAndSize("F0", size), moveText(x, y), showText(font.encodeText(line)), endText());
      }
    }
  }
  ops.push(endMarkedContent());
  return ctx.register(ctx.formXObject(ops, {
    BBox: [0, 0, w, h], Resources: { Font: { F0: font.ref } },
  }));
}
