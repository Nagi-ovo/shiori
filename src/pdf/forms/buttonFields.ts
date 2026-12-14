import {
  AcroButtonFlags, PDFArray, PDFDict, PDFHexString, PDFName, PDFRef, PDFStream, PDFString,
  type PDFObject,
} from "pdf-lib";
import { lookup } from "../import/pdfjsValues";
import { isButtonState, type ButtonState, type FormFieldName, type PdfButtonWidget } from "./model";
import type { WidgetPlacement } from "./readFields";

const key = PDFName.of;
const OFF = key("Off");

type Marks = {
  state: ButtonState;
  onName: PDFName;
  on: PDFRef;
  off: PDFRef | null;
};

export type ButtonWidget = WidgetPlacement & { control: PdfButtonWidget; marks: Marks };

function appearance(states: PDFDict, name: PDFName): PDFRef | undefined {
  const ref = states.get(name);
  const stream = states.lookup(name);
  if (!(ref instanceof PDFRef) || !(stream instanceof PDFStream)) return;
  const bounds = lookup(stream.dict, "BBox", PDFArray);
  if (stream.dict.lookup(key("Subtype")) === key("Form") && bounds?.size() === 4) return ref;
}

function marksFor(dict: PDFDict): Marks | undefined {
  const ap = lookup(dict, "AP", PDFDict);
  const states = ap && lookup(ap, "N", PDFDict);
  if (!states) return;
  const [onName, other] = states.keys().filter(name => name !== OFF);
  if (!onName || other) return;
  const state = onName.asString();
  if (!isButtonState(state)) return;
  const on = appearance(states, onName);
  const off = appearance(states, OFF);
  if (!on || (states.has(OFF) && !off)) return;
  return { state, onName, on, off: off ?? null };
}

type ButtonInput = {
  name: FormFieldName;
  label: string;
  placements: readonly WidgetPlacement[];
  bits: number;
  stored: PDFObject | undefined;
  options: PDFObject | undefined;
};

/** /Opt is positional. It describes the choices to a reader, while the
 * actual selection is the PDF name in a widget's normal appearance. */
export function readButtons(input: ButtonInput): ButtonWidget[] | undefined {
  const { bits, placements, options, stored, name, label } = input;
  if (bits & (AcroButtonFlags.PushButton | AcroButtonFlags.RadiosInUnison)) return;
  const radio = Boolean(bits & AcroButtonFlags.Radio);
  if (options !== undefined && (!(options instanceof PDFArray) || options.size() !== placements.length)) return;
  // Page isolation prunes /Kids, which would break positional /Opt entries
  // or leave a selected radio state with no surviving widget.
  if ((radio || options) && placements.some(p => p.sourceIndex !== placements[0]?.sourceIndex)) return;
  if (stored !== undefined && !(stored instanceof PDFName)) return;
  const selected = stored && stored !== OFF ? stored.asString() : null;
  if (selected !== null && !isButtonState(selected)) return;
  const choices = new Set<ButtonState>();
  const widgets: ButtonWidget[] = [];
  for (const [index, placement] of placements.entries()) {
    if (radio && !placement.printable) return;
    const { dict, rect } = placement;
    const marks = marksFor(dict);
    if (!marks) return;
    const on = selected === marks.state;
    if ((dict.lookup(key("AS")) ?? OFF) !== (on ? marks.onName : OFF)) return;
    const option = options?.lookup(index);
    const text = option instanceof PDFHexString || option instanceof PDFString ? option.decodeText().trim() : undefined;
    if (options && text === undefined) return;
    const caption = text || marks.onName.decodeText();
    const control: PdfButtonWidget = radio
      ? { kind: "radio", name, rect, label: label + " — " + caption, option: marks.state, value: selected }
      : { kind: "checkbox", name, rect, label, value: on };
    choices.add(marks.state);
    widgets.push({ ...placement, control, marks });
  }
  if (choices.size !== (radio ? placements.length : 1) || (selected !== null && !choices.has(selected))) return;
  return widgets;
}
