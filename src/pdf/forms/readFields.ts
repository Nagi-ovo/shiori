import {
  AcroFieldFlags, AcroTextFlags, AnnotationFlags, PDFArray, PDFBool, PDFDict, PDFHexString,
  PDFName, PDFNumber, PDFRef, PDFStream, PDFString, type PDFDocument, type PDFObject,
} from "pdf-lib";
import { sourcePageDicts } from "../import/sourcePages";
import { lookup } from "../import/pdfjsValues";
import { pdfSignatureIssue } from "../signatures";
import type { PdfRect } from "../model/types";
import { readButtons, type ButtonWidget } from "./buttonFields";
import { createChoiceReader } from "./choiceFields";
import {
  MAX_FIELD_TEXT, MAX_FORM_WIDGETS, isFieldText, isFormFieldName,
  type FormFieldName, type FormWidgetsByPage, type PdfChoiceWidget, type PdfFormWidget, type PdfTextWidget,
} from "./model";

const key = PDFName.of;
const SKIP_FIELD = AcroFieldFlags.ReadOnly | AcroFieldFlags.NoExport;
const SKIP_TEXT = AcroTextFlags.Password | AcroTextFlags.FileSelect | AcroTextFlags.RichText | AcroTextFlags.Comb;
const SKIP_WIDGET = AnnotationFlags.Invisible | AnnotationFlags.Hidden | AnnotationFlags.NoView |
  AnnotationFlags.Locked | AnnotationFlags.ReadOnly | AnnotationFlags.LockedContents |
  AnnotationFlags.NoRotate | AnnotationFlags.NoZoom | AnnotationFlags.ToggleNoView;

type Position = { sourceIndex: number; order: number; ref: PDFRef };
export type WidgetPlacement = Position & {
  dict: PDFDict;
  rect: PdfRect;
  printable: boolean;
};
export type TextWidget = WidgetPlacement & { control: PdfTextWidget };
export type ChoiceWidget = WidgetPlacement & { control: PdfChoiceWidget };
export type FieldWidget = TextWidget | ChoiceWidget | ButtonWidget;
type SourceField = { field: PDFDict; widgets: FieldWidget[] };

function text(value: PDFObject | undefined): string | undefined {
  if (value instanceof PDFString || value instanceof PDFHexString) return value.decodeText();
}

function number(value: PDFObject | undefined, fallback: number): number {
  return value === undefined ? fallback : value instanceof PDFNumber ? value.asNumber() : NaN;
}

function flags(value: PDFObject | undefined): number {
  const bits = number(value, 0);
  return Number.isSafeInteger(bits) && bits >= 0 && bits <= 0xffffffff ? bits : -1;
}

function hasActions(dict: PDFDict): boolean {
  const actions = dict.lookup(key("AA"));
  return dict.has(key("A")) || (actions !== undefined &&
    (!(actions instanceof PDFDict) || actions.keys().length !== 0));
}

function bounds(dict: PDFDict): PdfRect | undefined {
  const rect = lookup(dict, "Rect", PDFArray);
  if (!rect || rect.size() !== 4) return;
  const x1 = number(rect.lookup(0), NaN);
  const y1 = number(rect.lookup(1), NaN);
  const x2 = number(rect.lookup(2), NaN);
  const y2 = number(rect.lookup(3), NaN);
  const w = Math.abs(x2 - x1);
  const h = Math.abs(y2 - y1);
  if (!(w > 0 && h > 0 && Number.isFinite(w) && Number.isFinite(h))) return;
  return { x: Math.min(x1, x2), y: Math.min(y1, y2), w, h };
}

// Page membership comes from /Annots, not a widget's optional /P link.
function positions(pdf: PDFDocument): Map<PDFDict, Position | null> {
  const result = new Map<PDFDict, Position | null>();
  for (const [sourceIndex, page] of sourcePageDicts(pdf).entries()) {
    const annots = page && lookup(page, "Annots", PDFArray);
    if (!annots) continue;
    for (let order = 0; order < annots.size(); order++) {
      const ref = annots.get(order);
      const dict = annots.lookup(order);
      if (!(ref instanceof PDFRef) || !(dict instanceof PDFDict) ||
        dict.lookup(key("Subtype")) !== key("Widget")) continue;
      result.set(dict, result.has(dict) ? null : { ref, sourceIndex, order });
      if (result.size > MAX_FORM_WIDGETS) return new Map();
    }
  }
  return result;
}

type FieldInput = {
  readChoice: ReturnType<typeof createChoiceReader>;
  name: FormFieldName;
  field: PDFDict;
  ancestors: readonly PDFDict[];
  kids: readonly PDFDict[];
  locations: ReadonlyMap<PDFDict, Position | null>;
};

function readField({ name, field, ancestors, kids, locations, readChoice }: FieldInput): SourceField | undefined {
  const inherited = (attribute: string) => {
    const entry = key(attribute);
    return ancestors.find((node) => node.has(entry))?.lookup(entry);
  };
  const type = inherited("FT");
  if (type !== key("Tx") && type !== key("Btn") && type !== key("Ch")) return;
  const bits = flags(inherited("Ff"));
  if (bits & SKIP_FIELD) return;
  const label = text(field.lookup(key("TU")))?.trim() || name;
  const stored = inherited("V");
  const placements: WidgetPlacement[] = [];
  for (const dict of kids) {
    const location = locations.get(dict);
    const rect = bounds(dict);
    const widgetFlags = flags(dict.lookup(key("F")));
    const rotation = lookup(dict, "MK", PDFDict)?.lookup(key("R"));
    if (!location || !rect || hasActions(dict) || number(rotation, 0) !== 0 || (widgetFlags & SKIP_WIDGET)) return;
    placements.push({ ...location, dict, rect, printable: Boolean(widgetFlags & AnnotationFlags.Print) });
  }
  if (type === key("Btn")) {
    const widgets = readButtons({ name, label, placements, bits, stored, options: inherited("Opt") });
    return widgets && { field, widgets };
  }
  const styled = ({ rect, dict }: WidgetPlacement): Pick<PdfTextWidget, "fontSize" | "bold" | "align"> => {
    const appearance = text(dict.lookup(key("DA")) ?? inherited("DA")) ?? "";
    const match = /\/(\S+)\s+(\d+(?:\.\d+)?)\s+Tf/.exec(appearance);
    const size = Number(match?.[2]);
    const alignment = number(dict.lookup(key("Q")) ?? inherited("Q"), 0);
    return {
      fontSize: size > 0 && size <= rect.h ? size : Math.min(12, rect.h * 0.68),
      bold: /(?:bold|^HeBo$)/i.test(match?.[1] ?? ""),
      align: alignment === 1 ? "center" : alignment === 2 ? "right" : "left",
    };
  };
  if (type === key("Ch")) {
    const menu = readChoice({
      bits, placements: placements.length, entries: inherited("Opt"), stored, indices: field.lookup(key("I")),
    });
    if (!menu) return;
    const widgets = placements.map((placement): ChoiceWidget => ({
      ...placement,
      control: {
        kind: "choice", name, label, rect: placement.rect, multiline: false, ...styled(placement), ...menu,
      },
    }));
    return { field, widgets };
  }
  if (bits & SKIP_TEXT || field.has(key("RV"))) return;
  const max = number(inherited("MaxLen"), MAX_FIELD_TEXT);
  if (!Number.isSafeInteger(max) || max <= 0) return;
  const maxLength = Math.min(max, MAX_FIELD_TEXT);
  const value = stored === undefined ? "" : text(stored)?.replace(/\r\n?/g, "\n");
  const multiline = Boolean(bits & AcroTextFlags.Multiline);
  if (!isFieldText(value) || value.length > maxLength || (!multiline && value.includes("\n"))) return;
  const widgets: TextWidget[] = [];
  for (const placement of placements) {
    const control: PdfTextWidget = {
      name, label, value, rect: placement.rect, kind: "text", multiline, maxLength, ...styled(placement),
    };
    widgets.push({ ...placement, control });
  }
  return { field, widgets };
}

/** Read a bounded, connected AcroForm tree. Only the writer keeps raw PDF
 * objects. The viewer keeps the small control descriptions and page order.
 * A damaged or unsupported field never becomes a free-floating annotation. */
export function readFormFields(pdf: PDFDocument): ReadonlyMap<FormFieldName, SourceField> {
  const form = lookup(pdf.catalog, "AcroForm", PDFDict);
  if (!form || form.has(key("XFA")) || pdf.isEncrypted || pdfSignatureIssue(pdf)) return new Map();
  const roots = lookup(form, "Fields", PDFArray);
  if (!roots || !roots.size() || roots.size() > MAX_FORM_WIDGETS) return new Map();
  const locations = positions(pdf);
  if (!locations.size) return new Map();
  // Removing NeedAppearances must not blank a viewer-generated value.
  if (form.lookup(key("NeedAppearances")) === PDFBool.True) {
    for (const widget of locations.keys()) {
      const normal = lookup(widget, "AP", PDFDict)?.lookup(key("N"));
      if (!(normal instanceof PDFStream) && !(normal instanceof PDFDict)) return new Map();
    }
  }
  const fields = new Map<FormFieldName, SourceField>();
  const readChoice = createChoiceReader();
  const seen = new Set<FormFieldName>();
  const visited = new Set<PDFDict>();
  let remaining = MAX_FORM_WIDGETS * 3;
  const visit = (field: PDFDict, prefix: string, parents: readonly PDFDict[]) => {
    if (visited.has(field) || parents.length > 32 || hasActions(field)) return;
    visited.add(field);
    const partial = text(field.lookup(key("T")));
    if (!partial) return;
    const name = prefix ? prefix + "." + partial : partial;
    if (!isFormFieldName(name)) return;
    const ancestors = [field, ...parents];
    const children = lookup(field, "Kids", PDFArray);
    const kids: PDFDict[] = [];
    if (field.lookup(key("Subtype")) === key("Widget")) {
      kids.push(field);
    } else if (children && children.size() <= MAX_FORM_WIDGETS) {
      remaining -= children.size();
      if (remaining < 0) return;
      for (let i = 0; i < children.size(); i++) {
        const child = children.lookup(i);
        if (!(child instanceof PDFDict) || child.lookup(key("Parent")) !== field) return;
        if (child.has(key("T"))) visit(child, name, ancestors);
        else if (child.lookup(key("Subtype")) === key("Widget")) kids.push(child);
      }
    }
    if (!kids.length) return;
    if (seen.has(name)) {
      fields.delete(name);
      return;
    }
    seen.add(name);
    const record = readField({ field, name, kids, ancestors, locations, readChoice });
    if (record) fields.set(name, record);
  };
  for (let i = 0; i < roots.size(); i++) {
    const field = roots.lookup(i);
    if (field instanceof PDFDict && !field.has(key("Parent"))) visit(field, "", [form]);
  }
  return remaining < 0 ? new Map() : fields;
}

export function formWidgetsByPage(pdf: PDFDocument): FormWidgetsByPage {
  const pages = new Map<number, PdfFormWidget[]>();
  try {
    const controls = Array.from(readFormFields(pdf).values()).flatMap(({ widgets }) => widgets);
    controls.sort((a, b) => a.sourceIndex - b.sourceIndex || a.order - b.order);
    for (const { sourceIndex, control } of controls) {
      const list = pages.get(sourceIndex) ?? [];
      list.push(control);
      pages.set(sourceIndex, list);
    }
  } catch {
    // Annotation import is best-effort. The unmodified PDFium appearance
    // remains present even when a malformed field cannot be inspected.
    return new Map();
  }
  return pages;
}
