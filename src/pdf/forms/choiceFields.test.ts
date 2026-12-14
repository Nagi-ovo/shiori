import { describe, expect, test } from "bun:test";
import {
  AcroChoiceFlags, AcroFieldFlags, PDFArray, PDFDocument, PDFHexString, PDFName, PDFNumber,
  PDFString,
} from "pdf-lib";
import { sanitizeHistory } from "../../storage/draftValidation";
import { exportPdf } from "../export/exportPdf";
import type { DocumentModel, PageModel } from "../model/types";
import { FormExportError } from "./model";
import { formWidgetsByPage } from "./readFields";

const key = PDFName.of;
const pages: PageModel[] = [0, 1].map(sourceIndex => ({
  sourceIndex, widthPt: 400, heightPt: 600, rotation: 0, id: String(sourceIndex),
}));
const choice = { name: "card.branch", kind: "choice", value: "B23" };

function model({ edits, selection = pages }: { edits: unknown[]; selection?: PageModel[] }): DocumentModel {
  const [entry] = sanitizeHistory([{ pages: selection, overlays: [], formEdits: edits }]);
  if (!entry || "kind" in entry) throw new Error("Invalid saved field");
  return entry;
}

async function fixture({ shared = true } = {}) {
  const pdf = await PDFDocument.create();
  const one = pdf.addPage([400, 600]);
  const two = pdf.addPage([400, 600]);
  const form = pdf.getForm();
  const menu = form.createDropdown("card.branch");
  menu.setOptions(["Central", "Meadow Lane"]);
  menu.select("Central");
  menu.addToPage(one, { x: 40, y: 492, width: 188, height: 24, borderWidth: 0 });
  if (shared) menu.addToPage(two, { x: 40, y: 520, width: 188, height: 24, borderWidth: 0 });
  const field = menu.acroField.dict;
  const options = pdf.context.obj([
    [PDFString.of("A01"), PDFString.of("Central")],
    [PDFHexString.fromText("B23"), PDFString.of("Meadow Lane")],
    PDFString.of(" "),
    [PDFString.of("M02"), PDFHexString.fromText("みどり文庫")],
  ]);
  field.set(key("TU"), PDFHexString.fromText("Home branch"));
  field.set(key("Opt"), options);
  field.set(key("V"), PDFString.of("A01"));
  field.set(key("DV"), PDFString.of("A01"));
  field.set(key("I"), pdf.context.obj([0]));
  form.createCheckBox("notice").addToPage(one, { x: 42, y: 318 });
  return { pdf, field, options };
}

function save(pdf: PDFDocument) {
  return pdf.save({ updateFieldAppearances: false });
}

describe("reading a single-choice PDF field", () => {
  test("keeps the paired export strings, labels and blank option in the original order", async () => {
    const { pdf } = await fixture();
    const fields = formWidgetsByPage(await PDFDocument.load(await save(pdf)));
    expect(fields.get(0)).toMatchObject([{
      kind: "choice", name: "card.branch", label: "Home branch", value: "A01",
      rect: { x: 40, y: 492, w: 188, h: 24 },
      options: [
        { value: "A01", label: "Central" },
        { value: "B23", label: "Meadow Lane" },
        { value: " ", label: " " },
        { value: "M02", label: "みどり文庫" },
      ],
    }, { kind: "checkbox", name: "notice" }]);
    expect(fields.get(1)).toMatchObject([{ kind: "choice", name: "card.branch", value: "A01" }]);
  });

  test("keeps no selection separate from a real empty string or a space", async () => {
    const { pdf, field, options } = await fixture();
    field.delete(key("I"));
    field.delete(key("V"));
    expect(formWidgetsByPage(pdf).get(1)).toMatchObject([{ value: null }]);
    field.set(key("V"), PDFString.of(" "));
    expect(formWidgetsByPage(pdf).get(1)).toMatchObject([{ value: " " }]);
    options.set(2, PDFString.of(""));
    field.set(key("V"), PDFString.of(""));
    expect(formWidgetsByPage(pdf).get(1)).toMatchObject([{ value: "" }]);
  });

  test("leaves unsupported or conflicting choices untouched without hiding a valid neighbour", async () => {
    for (const mode of ["locked", "action", "free", "list", "many", "unlisted", "pair", "line",
      "code", "label", "index", "indices", "multi-value", "oversize", "empty", "large-label", "control"]) {
      const { pdf, field, options } = await fixture();
      if (mode === "locked") field.set(key("Ff"), PDFNumber.of(AcroChoiceFlags.Combo | AcroFieldFlags.ReadOnly));
      if (mode === "action") field.set(key("AA"), pdf.context.obj({ V: { S: "JavaScript" } }));
      if (mode === "free") field.set(key("Ff"), PDFNumber.of(AcroChoiceFlags.Combo | AcroChoiceFlags.Edit));
      if (mode === "list") field.set(key("Ff"), PDFNumber.of(0));
      if (mode === "many") field.set(key("Ff"), PDFNumber.of(AcroChoiceFlags.Combo | AcroChoiceFlags.MultiSelect));
      if (mode === "unlisted") field.set(key("V"), PDFString.of("Central"));
      if (mode === "pair") options.set(0, pdf.context.obj([PDFString.of("A01")]));
      if (mode === "line") options.push(PDFString.of("Line\nBreak"));
      if (mode === "code") options.push(PDFString.of("B23"));
      if (mode === "label") options.push(PDFString.of(" Meadow  Lane "));
      if (mode === "control") options.push(PDFHexString.fromText("Hidden\u202eCode"));
      if (mode === "index") field.set(key("I"), pdf.context.obj([1]));
      if (mode === "indices") field.set(key("I"), pdf.context.obj([0, 1]));
      if (mode === "multi-value") field.set(key("V"), pdf.context.obj([PDFString.of("A01"), PDFString.of("B23")]));
      if (mode === "oversize") {
        for (let i = 0; i < 10_000; i++) options.push(PDFString.of(String(i)));
      }
      if (mode === "empty") field.set(key("Opt"), pdf.context.obj([]));
      if (mode === "large-label") options.push(PDFString.of("Z".repeat(32_769)));
      const fields = formWidgetsByPage(pdf);
      expect(fields.get(0), mode).toMatchObject([{ kind: "checkbox" }]);
      expect(fields.has(1), mode).toBe(false);
    }
  });

  test("validates a restored choice without treating blank entries as no edit", () => {
    const valid = ["B23", "", " "].map(value =>
      ({ pages, overlays: [], formEdits: [{ ...choice, value }] }));
    const invalid = [0, null, {}, ["B23"], true, "X\rY", "c\0d", "\ud800"].map(value =>
      ({ pages, overlays: [], formEdits: [{ ...choice, value }] }));
    const restored: unknown = sanitizeHistory([...valid, ...invalid]);
    expect(restored).toEqual(valid);
  });
});

describe("saving a PDF choice", () => {
  test("writes the author's empty export code for an explicit option with a visible label", async () => {
    const { pdf, options } = await fixture();
    options.set(2, pdf.context.obj([PDFString.of(""), PDFString.of("No preference")]));
    const edited = model({ edits: [{ ...choice, value: "" }] });
    const saved = await PDFDocument.load((await exportPdf(await save(pdf), edited)).bytes);
    expect(saved.getForm().getDropdown("card.branch").getSelected()).toEqual([""]);
    expect(formWidgetsByPage(saved).get(1)).toMatchObject([{ kind: "choice", value: "" }]);
  });

  test("updates the selected index and underlying value on both widgets, preserving options and defaults", async () => {
    const { pdf } = await fixture();
    const input = await save(pdf);
    for (const { value, index } of [{ value: "B23", index: 1 }, { value: " ", index: 2 }]) {
      const edited = model({ edits: [{ ...choice, value }] });
      const saved = await PDFDocument.load((await exportPdf(input, edited)).bytes);
      const dropdown = saved.getForm().getDropdown("card.branch");
      expect(dropdown.getSelected()).toEqual([value]);
      expect(dropdown.getOptions()).toEqual(["Central", "Meadow Lane", " ", "みどり文庫"]);
      const field = dropdown.acroField.dict;
      expect(field.lookup(key("DV"), PDFString).decodeText()).toBe("A01");
      expect(field.lookup(key("I"), PDFArray).lookup(0, PDFNumber).asNumber()).toBe(index);
      expect(dropdown.acroField.getWidgets()).toHaveLength(2);
      expect(formWidgetsByPage(saved).get(1)).toMatchObject([{ kind: "choice", value }]);
    }
    expect((await PDFDocument.load(input)).getForm().getDropdown("card.branch").getSelected()).toEqual(["A01"]);
  });

  test("a Japanese label with an ASCII code needs its font only on an included page", async () => {
    const { pdf } = await fixture({ shared: false });
    const input = await save(pdf);
    const edits = [{ ...choice, value: "M02" }];
    await expect(exportPdf(input, model({ edits }))).rejects.toBeInstanceOf(FormExportError);
    const omitted = await PDFDocument.load((await exportPdf(input, model({ edits, selection: pages.slice(1) }))).bytes);
    expect(omitted.getForm().getFields()).toHaveLength(0);
    const unicodeJpFontBytes = new Uint8Array(await Bun.file("src/assets/fonts/NotoSansJP-Regular.otf").arrayBuffer());
    const result = await exportPdf(input, model({ edits }), { unicodeJpFontBytes });
    expect(result.lostChars).toBe(0);
    const saved = await PDFDocument.load(result.bytes);
    const dropdown = saved.getForm().getDropdown("card.branch");
    expect(dropdown.getSelected()).toEqual(["M02"]);
    for (const widget of dropdown.acroField.getWidgets()) expect(widget.getAppearances()?.normal).toBeDefined();
  });

  test("handles an absent index, selected pages, flattening and original-only output", async () => {
    const { pdf, field } = await fixture();
    field.delete(key("I"));
    const input = await save(pdf);
    const selected = model({ edits: [choice], selection: pages.slice(1) });
    const single = await PDFDocument.load((await exportPdf(input, selected)).bytes);
    const menu = single.getForm().getDropdown("card.branch");
    expect(menu.getSelected()).toEqual(["B23"]);
    expect(menu.acroField.getWidgets()).toHaveLength(1);
    const all = model({ edits: [choice] });
    const flat = await PDFDocument.load((await exportPdf(input, all, { mode: "flatten" })).bytes);
    expect(flat.getForm().getFieldMaybe("card.branch")).toBeUndefined();
    expect(flat.getForm().getCheckBox("notice").isChecked()).toBe(false);
    for (const page of flat.getPages()) expect(page.node.Contents()).toBeDefined();
    const stripped = await PDFDocument.load((await exportPdf(input, all, { mode: "none" })).bytes);
    expect(stripped.getForm().getFields()).toHaveLength(0);
  });

  test("rejects a label, an unsupported field, an unknown code and a cross-kind edit", async () => {
    const { pdf } = await fixture();
    const input = await save(pdf);
    for (const edit of [
      { ...choice, value: "Central" }, { ...choice, value: "B24" },
      { ...choice, name: "notice" }, { ...choice, kind: "text" },
    ]) {
      await expect(exportPdf(input, model({ edits: [edit] }))).rejects.toBeInstanceOf(FormExportError);
    }
  });
});
