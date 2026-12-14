import {
  PDFArray, PDFDict, PDFHexString, PDFName, StandardFonts,
  drawObject, popGraphicsState, pushGraphicsState, translate,
  type PDFDocument, type PDFRef,
} from "pdf-lib";
import { lookup } from "../import/pdfjsValues";
import type { FontSet } from "../export/exportFonts";
import { observeAnnotationRemoval } from "../export/structureProjection";
import { FormExportError, isFormEdits, type FormEdit } from "./model";
import { readFormFields, type FieldWidget } from "./readFields";
import { textAppearance } from "./textAppearance";

const key = PDFName.of;

type Change = {
  field: PDFDict;
  widgets: FieldWidget[];
  edit: FormEdit;
};

function changes(input: {
  source: PDFDocument;
  edits: readonly FormEdit[];
  sourceIndices: readonly number[];
}): Change[] {
  const { source, edits, sourceIndices } = input;
  if (!isFormEdits(edits)) throw new FormExportError("invalid");
  const selected = new Set(sourceIndices);
  const fields = readFormFields(source);
  const result: Change[] = [];
  for (const edit of edits) {
    const record = fields.get(edit.name);
    if (!record) throw new FormExportError("invalid");
    const widgets = record.widgets.filter(widget => selected.has(widget.sourceIndex));
    if (!widgets.length) continue;
    for (const { control } of widgets) {
      if (edit.value.length > control.maxLength || edit.value.includes("\r") ||
          (!control.multiline && edit.value.includes("\n"))) throw new FormExportError("invalid");
    }
    result.push({ edit, widgets, field: record.field });
  }
  return result;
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

function flattenWidget(input: {
  source: PDFDocument;
  form: PDFDict;
  widget: FieldWidget;
  appearance: PDFRef;
}) {
  const { source, form, widget, appearance } = input;
  const page = source.getPage(widget.sourceIndex);
  const { x, y } = widget.control.rect;
  const name = page.node.newXObject("Field", appearance);
  page.pushOperators(pushGraphicsState(), translate(x, y), drawObject(name), popGraphicsState());
  page.node.removeAnnot(widget.ref);
  detachWidget(form, widget.dict);
}

/** Apply changes to the private copy before copyPages carries its form tree
 * and appearance resources into the output. Never call pdf-lib's getForm()
 * here. It also rewrites untouched fields and removes XFA on access. */
export async function writeFields(input: {
  source: PDFDocument;
  edits: readonly FormEdit[];
  sourceIndices: readonly number[];
  fonts: FontSet;
  flatten: boolean;
  removedKids: ReadonlySet<PDFDict> | undefined;
}): Promise<ReadonlySet<PDFDict> | undefined> {
  const { source, edits, fonts, flatten, removedKids } = input;
  if (!edits.length) return removedKids;
  const pending = changes(input);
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
  for (const { field, edit, widgets } of pending) {
    field.set(key("V"), PDFHexString.fromText(edit.value.replace(/\n/g, "\r")));
    for (const widget of widgets) {
      const font = widget.control.bold ? bold : regular;
      const appearance = textAppearance({ widget, fonts, font, value: edit.value });
      if (remove.has(widget.dict)) {
        flattenWidget({ source, form, widget, appearance });
      } else {
        widget.dict.set(key("AP"), source.context.obj({ N: appearance }));
      }
    }
  }
  return released ? new Set([...(removedKids ?? []), ...released]) : removedKids;
}
