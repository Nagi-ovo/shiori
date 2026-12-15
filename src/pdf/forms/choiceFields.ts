import {
  AcroChoiceFlags, PDFArray, PDFHexString, PDFNumber, PDFString, type PDFObject,
} from "pdf-lib";
import {
  isChoiceText, isChoiceValue, type ChoiceOption, type ChoiceValue, type PdfChoiceWidget,
} from "./model";

function decode(entry: PDFObject | undefined): string | undefined {
  if (entry instanceof PDFString || entry instanceof PDFHexString) return entry.decodeText();
}

function option(entry: PDFObject | undefined): ChoiceOption | undefined {
  if (entry instanceof PDFArray) {
    if (entry.size() !== 2) return;
    const value = decode(entry.lookup(0));
    const label = decode(entry.lookup(1));
    if (isChoiceValue(value) && isChoiceText(label)) return { value, label };
    return;
  }
  const value = decode(entry);
  if (isChoiceValue(value)) return { value, label: value };
}

type ChoiceInput = {
  bits: number;
  placements: number;
  entries: PDFObject | undefined;
  stored: PDFObject | undefined;
  indices: PDFObject | undefined;
};

/** A small shared /Opt object can expand into many menus. Bound the total
 * work and the number of option nodes across all copies in one document. */
export function createChoiceReader() {
  let remaining = 20_000;
  let characters = 1_000_000;
  return ({ bits, placements, entries, stored, indices }: ChoiceInput):
    Pick<PdfChoiceWidget, "options" | "value"> | undefined => {
    if (!(bits & AcroChoiceFlags.Combo) || bits & (AcroChoiceFlags.Edit | AcroChoiceFlags.MultiSelect)) return;
    if (!(entries instanceof PDFArray) || !entries.size() || entries.size() > 1024) return;
    const cost = entries.size() * placements;
    if (cost > remaining) return;
    remaining -= cost;

    const options: ChoiceOption[] = [];
    const codes = new Set<ChoiceValue>();
    const labels = new Set<string>();
    for (let index = 0; index < entries.size(); index++) {
      const item = option(entries.lookup(index));
      if (!item || codes.has(item.value)) return;
      characters -= (item.value.length + item.label.length) * placements;
      if (characters < 0) return;
      // Native menus collapse whitespace. Do not expose two choices that
      // look identical but submit different values.
      const visible = item.label.trim().replace(/\s+/gu, " ");
      if (labels.has(visible)) return;
      labels.add(visible);
      codes.add(item.value);
      options.push(item);
    }

    const value = stored === undefined ? null : decode(stored);
    if (value !== null && (!isChoiceValue(value) || !codes.has(value))) return;
    if (indices !== undefined) {
      if (!(indices instanceof PDFArray) || indices.size() !== (value === null ? 0 : 1)) return;
      if (value !== null) {
        const index = indices.lookup(0);
        if (!(index instanceof PDFNumber) || options[index.asNumber()]?.value !== value) return;
      }
    }
    return { options, value };
  };
}
