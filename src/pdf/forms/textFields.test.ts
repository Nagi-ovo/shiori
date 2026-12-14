import { describe, expect, test } from "bun:test";
import {
  PDFBool, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFString,
} from "pdf-lib";
import { sanitizeHistory } from "../../storage/draftValidation";
import { exportPdf, ExportSignedSourceError } from "../export/exportPdf";
import { importFileAnnotations } from "../import/annotations";
import type { DocumentModel, PageModel } from "../model/types";
import type { PdfFormWidget } from "./model";

const pages: PageModel[] = [0, 1].map((sourceIndex) => ({
  sourceIndex, widthPt: 400, heightPt: 600, rotation: 0, id: String(sourceIndex),
}));

function model(values: Record<string, string>, selection = pages): DocumentModel {
  const formEdits = Object.entries(values).map(([name, value]) => ({ kind: "text", name, value }));
  const [checked] = sanitizeHistory([{ pages: selection, overlays: [], formEdits }]);
  if (!checked || "kind" in checked) throw new Error("Invalid field change fixture");
  return checked;
}

async function fixture() {
  const pdf = await PDFDocument.create();
  const one = pdf.addPage([400, 600]);
  const two = pdf.addPage([400, 600]);
  const form = pdf.getForm();
  const name = form.createTextField("member.name");
  name.acroField.dict.set(PDFName.of("TU"), PDFHexString.fromText("Cardholder"));
  name.setMaxLength(20);
  name.setText("Original");
  name.addToPage(one, { x: 40, y: 510, width: 220, height: 24, borderWidth: 0 });
  name.addToPage(two, { x: 60, y: 420, width: 200, height: 24, borderWidth: 0 });
  const address = form.createTextField("address");
  address.enableMultiline();
  address.addToPage(two, { x: 40, y: 310, width: 250, height: 56 });
  const locked = form.createTextField("office");
  locked.setText("Staff");
  locked.enableReadOnly();
  locked.addToPage(one, { x: 40, y: 390, width: 250, height: 22 });
  const flag = form.createCheckBox("checked");
  flag.addToPage(one, { x: 40, y: 310, width: 20, height: 20 });
  flag.check();
  return pdf;
}

async function controls(pdf: PDFDocument) {
  const result: { page: number; field: PdfFormWidget }[] = [];
  // Appearance regeneration opens getForm(), which strips XFA from fixtures.
  const bytes = await pdf.save({ updateFieldAppearances: false });
  const overlays = await importFileAnnotations(pages, bytes, 0, {
    onFormWidgets: (byPage) => {
      for (const [page, fields] of byPage) {
        for (const field of fields) {
          if (field.kind === "text") result.push({ page, field });
        }
      }
    },
  });
  expect(overlays).toEqual([]);
  return result;
}

describe("source PDF form text", () => {
  test("imports names, labels, length and both widgets in page order without annotations", async () => {
    expect(await controls(await fixture())).toMatchObject([
      { page: 0, field: {
        name: "member.name", label: "Cardholder", value: "Original", maxLength: 20,
        rect: { x: 40, y: 510, w: 220, h: 24 }, multiline: false,
      } },
      { page: 1, field: { name: "member.name", value: "Original", rect: { x: 60, y: 420 } } },
      { page: 1, field: { name: "address", label: "address", value: "", multiline: true } },
    ]);
  });

  test("omits scripted, file-selection, password, rich, hidden and non-viewable inputs", async () => {
    const pdf = await fixture();
    const form = pdf.getForm();
    const first = pdf.getPage(0);
    const scripted = form.getTextField("address");
    scripted.acroField.dict.set(PDFName.of("AA"), pdf.context.obj({ V: { S: "JavaScript" } }));
    const password = form.createTextField("password");
    password.addToPage(first);
    password.enablePassword();
    const file = form.createTextField("file");
    file.addToPage(first);
    file.enableFileSelection();
    const rich = form.createTextField("rich");
    rich.addToPage(first);
    rich.enableRichFormatting();
    for (const flag of [1, 2, 32]) {
      const hidden = form.createTextField("hidden" + flag);
      hidden.addToPage(first);
      for (const widget of hidden.acroField.getWidgets()) widget.setFlags(flag);
    }
    const names: string[] = (await controls(pdf)).map(({ field }) => field.name);
    expect(names).toEqual(["member.name", "member.name"]);
  });

  test("never takes over XFA or signed forms", async () => {
    for (const key of ["XFA", "SigFlags"]) {
      const pdf = await fixture();
      const form = pdf.catalog.lookup(PDFName.of("AcroForm"), PDFDict);
      form.set(PDFName.of(key), key === "XFA" ? PDFString.of("XFA") : PDFNumber.of(1));
      expect(await controls(pdf)).toEqual([]);
    }
  });

  test("leaves viewer-generated appearances alone when an untouched widget needs one", async () => {
    const pdf = await fixture();
    const locked = pdf.getForm().getTextField("office");
    for (const widget of locked.acroField.getWidgets()) widget.dict.delete(PDFName.of("AP"));
    const form = pdf.catalog.lookup(PDFName.of("AcroForm"), PDFDict);
    form.set(PDFName.of("NeedAppearances"), PDFBool.True);
    expect(await controls(pdf)).toEqual([]);
  });
});

describe("writing a filled PDF", () => {
  test("turns off automatic regeneration when every widget has an appearance", async () => {
    const pdf = await fixture();
    pdf.catalog.lookup(PDFName.of("AcroForm"), PDFDict).set(PDFName.of("NeedAppearances"), PDFBool.True);
    const output = await exportPdf(await pdf.save(), model({ "member.name": "Lee" }));
    const saved = await PDFDocument.load(output.bytes);
    expect(saved.catalog.lookup(PDFName.of("AcroForm"), PDFDict).lookup(PDFName.of("NeedAppearances")))
      .not.toBe(PDFBool.True);
    expect(saved.getForm().getTextField("member.name").getText()).toBe("Lee");
    expect(saved.getForm().getTextField("office").getText()).toBe("Staff");
  });

  test("keeps the non-printing sibling live when only one shared widget can print", async () => {
    const pdf = await fixture();
    const [, second] = pdf.getForm().getTextField("member.name").acroField.getWidgets();
    if (!second) throw new Error("Missing shared field fixture");
    second.setFlags(0);
    const output = await exportPdf(await pdf.save(), model({ "member.name": "Lee" }), { mode: "flatten" });
    const saved = await PDFDocument.load(output.bytes);
    const name = saved.getForm().getTextField("member.name");
    expect(name.getText()).toBe("Lee");
    expect(name.acroField.getWidgets()).toHaveLength(1);
    expect(name.acroField.getWidgets()[0]?.getFlags()).toBe(0);
    expect(saved.getPage(0).node.Contents()).toBeDefined();
    expect(saved.getPage(1).node.Contents()).toBeUndefined();
  });

  test("retains a Japanese name in the editable field and generates a visible appearance", async () => {
    const input = await (await fixture()).save();
    const unicodeJpFontBytes = new Uint8Array(
      await Bun.file("src/assets/fonts/NotoSansJP-Regular.otf").arrayBuffer(),
    );
    const result = await exportPdf(input, model({ "member.name": "山田はな" }), { unicodeJpFontBytes });
    const saved = await PDFDocument.load(result.bytes);
    const field = saved.getForm().getTextField("member.name");
    expect(field.getText()).toBe("山田はな");
    expect(result.lostChars).toBe(0);
    for (const widget of field.acroField.getWidgets()) expect(widget.getAppearances()?.normal).toBeDefined();
  });

  test("a change to only a field writes the new value and appearances to both widgets", async () => {
    const pdf = await fixture();
    const input = await pdf.save();
    const result = await exportPdf(input, model({ "member.name": "Élodie Lee" }));
    const saved = await PDFDocument.load(result.bytes);
    const field = saved.getForm().getTextField("member.name");
    expect(field.getText()).toBe("Élodie Lee");
    expect(field.acroField.getWidgets()).toHaveLength(2);
    for (const widget of field.acroField.getWidgets()) expect(widget.getAppearances()?.normal).toBeDefined();
    expect(saved.getForm().getCheckBox("checked").isChecked()).toBe(true);
    expect(saved.getForm().getTextField("office").getText()).toBe("Staff");
    expect((await PDFDocument.load(input)).getForm().getTextField("member.name").getText()).toBe("Original");
  });

  test("a selected page excludes undisplayed private values and the other shared widget", async () => {
    const changes = model({ "member.name": "Lee", address: "Unit 8\nExample Drive" }, pages.slice(0, 1));
    const result = await exportPdf(await (await fixture()).save(), changes);
    const saved = await PDFDocument.load(result.bytes);
    expect(saved.getPageCount()).toBe(1);
    const fields = saved.getForm();
    expect(fields.getFieldMaybe("address")).toBeUndefined();
    expect(fields.getTextField("member.name").getText()).toBe("Lee");
    expect(fields.getTextField("member.name").acroField.getWidgets()).toHaveLength(1);
  });

  test("clearing a prefill is distinct from leaving it alone and from removing all forms", async () => {
    const input = await (await fixture()).save();
    const edit = model({ "member.name": "" });
    const cleared = await PDFDocument.load((await exportPdf(input, edit)).bytes);
    expect(cleared.getForm().getTextField("member.name").getText() ?? "").toBe("");
    const bare = await PDFDocument.load((await exportPdf(input, edit, { mode: "none" })).bytes);
    expect(bare.getForm().getFields()).toHaveLength(0);
  });

  test("flatten burns only changed fields and keeps unedited controls", async () => {
    const input = await (await fixture()).save();
    const changed = model({ "member.name": "Lee" });
    const result = await exportPdf(input, changed, { mode: "flatten" });
    const saved = await PDFDocument.load(result.bytes);
    expect(saved.getForm().getFieldMaybe("member.name")).toBeUndefined();
    expect(saved.getForm().getCheckBox("checked").isChecked()).toBe(true);
    for (const page of saved.getPages()) expect(page.node.Contents()).toBeDefined();
  });

  test("never claims success with stale, locked, oversized or ill-formed edits", async () => {
    const input = await (await fixture()).save();
    for (const change of [
      model({ missing: "Lost" }), model({ office: "Overwrite" }),
      model({ "member.name": "1".repeat(21) }), model({ "member.name": "A\nB" }),
    ]) {
      await expect(exportPdf(input, change)).rejects.toThrow();
    }
    const pdf = await fixture();
    pdf.catalog.lookup(PDFName.of("AcroForm"), PDFDict).set(PDFName.of("SigFlags"), PDFNumber.of(1));
    await expect(exportPdf(await pdf.save(), model({ "member.name": "Lee" })))
      .rejects.toBeInstanceOf(ExportSignedSourceError);
  });
});
