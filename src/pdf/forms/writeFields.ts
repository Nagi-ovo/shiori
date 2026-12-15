import {
  PDFArray, PDFDict, PDFHexString, PDFName, PDFStream, StandardFonts,
  concatTransformationMatrix, drawObject, popGraphicsState, pushGraphicsState, translate,
  type PDFDocument, type PDFRef,
} from "pdf-lib";
import { lookup } from "../import/pdfjsValues";
import type { FontSet } from "../export/exportFonts";
import { observeAnnotationRemoval } from "../export/structureProjection";
import { identity, transformedBox } from "../export/semantic/geometry";
import { numberArray } from "../export/semantic/pdfValues";
import { FormExportError, isFormEdits, type ChoiceOption, type FormEdit } from "./model";
import { readFormFields, type ChoiceWidget, type FieldWidget, type TextWidget } from "./readFields";
import type { ButtonWidget } from "./buttonFields";
import { textAppearance } from "./textAppearance";

const key = PDFName.of;

type Change =
  | { kind: "text"; field: PDFDict; widgets: TextWidget[]; value: string }
  | { kind: "choice"; field: PDFDict; widgets: ChoiceWidget[]; option: ChoiceOption; index: number }
  | { kind: "button"; field: PDFDict; widgets: ButtonWidget[]; value: PDFName };

function buttonValue(edit: Extract<FormEdit, { kind: "checkbox" | "radio" }>, widgets: ButtonWidget[]): PDFName {
  if (widgets.some(widget => widget.control.kind !== edit.kind)) throw new FormExportError("invalid");
  if (edit.kind === "checkbox" && !edit.value) return key("Off");
  const selected = edit.kind === "checkbox" ? widgets[0] : widgets.find(w => w.marks.state === edit.value);
  if (!selected) throw new FormExportError("invalid");
  return selected.marks.onName;
}

/** Resolve choices against the source before loading fonts. The code
 * submitted by a form may be ASCII even when its label needs a CJK face. */
export function prepareFields(input: {
  source: PDFDocument;
  edits: readonly FormEdit[];
  sourceIndices: readonly number[];
}): { changes: Change[]; text: string[] } {
  const { source, edits, sourceIndices } = input;
  if (!edits.length) return { changes: [], text: [] };
  if (!isFormEdits(edits)) throw new FormExportError("invalid");
  const selected = new Set(sourceIndices);
  const fields = readFormFields(source);
  const result: Change[] = [];
  const text: string[] = [];
  for (const edit of edits) {
    const record = fields.get(edit.name);
    if (!record) throw new FormExportError("invalid");
    const widgets = record.widgets.filter(widget => selected.has(widget.sourceIndex));
    if (!widgets.length) continue;
    if (edit.kind === "choice") {
      if (!widgets.every((widget): widget is ChoiceWidget => widget.control.kind === "choice")) {
        throw new FormExportError("invalid");
      }
      const options = widgets[0]?.control.options ?? [];
      const index = options.findIndex(item => item.value === edit.value);
      const option = options[index];
      if (!option) throw new FormExportError("invalid");
      result.push({ kind: "choice", field: record.field, widgets, option, index });
      text.push(option.label);
      continue;
    }
    if (edit.kind !== "text") {
      if (!widgets.every(widget => "marks" in widget)) throw new FormExportError("invalid");
      result.push({ kind: "button", field: record.field, widgets, value: buttonValue(edit, widgets) });
      continue;
    }
    if (!widgets.every((widget): widget is TextWidget => widget.control.kind === "text")) {
      throw new FormExportError("invalid");
    }
    for (const { control } of widgets) {
      if (edit.value.length > control.maxLength || edit.value.includes("\r") ||
          (!control.multiline && edit.value.includes("\n"))) throw new FormExportError("invalid");
    }
    result.push({ kind: "text", widgets, field: record.field, value: edit.value });
    text.push(edit.value);
  }
  return { changes: result, text };
}

// Removing /Annots alone leaves ghost widgets on surviving siblings through
// /Parent and /Kids. Walk up only as long as each group becomes empty.
function detachWidget(form: PDFDict, node: PDFDict) {
  const parent = lookup(node, "Parent", PDFDict);
  const children = parent ? lookup(parent, "Kids", PDFArray) : lookup(form, "Fields", PDFArray);
  if (!children) throw new FormExportError("invalid");
  for (let i = children.size() - 1; i >= 0; i--) {
    if (children.lookup(i) === node) children.remove(i);
  }
  if (parent && !children.size()) detachWidget(form, parent);
}

// A widget appearance paints its own Matrix first. Fit the transformed
// bounding box, including a non-zero origin, to the widget's PDF rectangle.
function buttonPlacement(widget: ButtonWidget, appearance: PDFRef) {
  const { dict } = widget.dict.context.lookup(appearance, PDFStream);
  const bbox = numberArray(dict.lookup(key("BBox")), 4);
  const matrix = dict.has(key("Matrix")) ? numberArray(dict.lookup(key("Matrix")), 6) : identity;
  const box = bbox && matrix && transformedBox(matrix, bbox);
  if (!box?.w || !box.h) throw new FormExportError("invalid");
  const { x, y, w, h } = widget.rect;
  const sx = w / box.w;
  const sy = h / box.h;
  const tx = x - box.x * sx;
  const ty = y - box.y * sy;
  if (![sx, sy, tx, ty].every(Number.isFinite)) throw new FormExportError("invalid");
  return concatTransformationMatrix(sx, 0, 0, sy, tx, ty);
}

function flattenWidget(input: {
  source: PDFDocument;
  form: PDFDict;
  widget: FieldWidget;
  appearance: PDFRef | null;
}) {
  const { source, form, widget, appearance } = input;
  const page = source.getPage(widget.sourceIndex);
  if (appearance) {
    const matrix = "marks" in widget
      ? buttonPlacement(widget, appearance)
      : translate(widget.rect.x, widget.rect.y);
    const name = page.node.newXObject("Field", appearance);
    page.pushOperators(pushGraphicsState(), matrix, drawObject(name), popGraphicsState());
  }
  page.node.removeAnnot(widget.ref);
  detachWidget(form, widget.dict);
}

/** Apply changes to the private copy before copyPages carries its form tree
 * and appearance resources into the output. Never call pdf-lib's getForm()
 * here. It also rewrites untouched fields and removes XFA on access. */
export async function writeFields(input: {
  source: PDFDocument;
  changes: readonly Change[];
  fonts: FontSet;
  flatten: boolean;
  removedKids: ReadonlySet<PDFDict> | undefined;
}): Promise<ReadonlySet<PDFDict> | undefined> {
  const { source, changes: pending, fonts, flatten, removedKids } = input;
  if (!pending.length) return removedKids;
  const form = source.catalog.lookup(key("AcroForm"), PDFDict);
  form.delete(key("NeedAppearances"));
  const remove = new Set<PDFDict>();
  if (flatten) {
    for (const { widgets } of pending) {
      for (const widget of widgets) if (widget.printable) remove.add(widget.dict);
    }
  }
  const released = remove.size ? observeAnnotationRemoval(source, remove) : undefined;
  // The base fonts in FontSet belong to the destination document. All new
  // streams and their references here must belong to the private source.
  const regular = await source.embedFont(StandardFonts.Helvetica);
  const bold = await source.embedFont(StandardFonts.HelveticaBold);
  for (const change of pending) {
    const { field } = change;
    if (change.kind === "button") {
      const { value, widgets } = change;
      field.set(key("V"), value);
      for (const widget of widgets) {
        const selected = widget.marks.onName === value;
        if (remove.has(widget.dict)) {
          const appearance = selected ? widget.marks.on : widget.marks.off;
          flattenWidget({ source, form, widget, appearance });
        } else {
          widget.dict.set(key("AS"), selected ? value : key("Off"));
        }
      }
      continue;
    }
    if (change.kind === "choice") {
      field.set(key("V"), PDFHexString.fromText(change.option.value));
      if (field.has(key("I"))) field.set(key("I"), source.context.obj([change.index]));
    } else {
      field.set(key("V"), PDFHexString.fromText(change.value.replace(/\n/g, "\r")));
    }
    const value = change.kind === "choice" ? change.option.label : change.value;
    for (const widget of change.widgets) {
      const font = widget.control.bold ? bold : regular;
      const appearance = textAppearance({ widget, fonts, font, value });
      if (remove.has(widget.dict)) {
        flattenWidget({ source, form, widget, appearance });
      } else {
        widget.dict.set(key("AP"), source.context.obj({ N: appearance }));
      }
    }
  }
  return released ? new Set([...(removedKids ?? []), ...released]) : removedKids;
}
