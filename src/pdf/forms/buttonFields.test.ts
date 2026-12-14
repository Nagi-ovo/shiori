import { describe, expect, test } from "bun:test";
import {
  AcroButtonFlags, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFString,
} from "pdf-lib";
import { sanitizeHistory } from "../../storage/draftValidation";
import { exportPdf } from "../export/exportPdf";
import type { DocumentModel, PageModel } from "../model/types";
import { formWidgetsByPage } from "./readFields";
import { FormExportError } from "./model";

const key = PDFName.of;
const pages: PageModel[] = [0, 1].map(sourceIndex => ({
  sourceIndex, widthPt: 400, heightPt: 600, rotation: 0, id: String(sourceIndex),
}));
const reminders = { kind: "checkbox", name: "card.reminders", value: true };
const byMail = { kind: "radio", name: "card.pickup", value: "/2" };

function model(formEdits: unknown[], selection = pages): DocumentModel {
  const [entry] = sanitizeHistory([{ pages: selection, overlays: [], formEdits }]);
  if (!entry || "kind" in entry) throw new Error("Invalid saved field");
  return entry;
}

async function fixture(split = false) {
  const pdf = await PDFDocument.create();
  const one = pdf.addPage([400, 600]);
  const two = pdf.addPage([400, 600]);
  const form = pdf.getForm();
  const check = form.createCheckBox("card.reminders");
  check.acroField.dict.set(key("TU"), PDFHexString.fromText("Send reminders"));
  check.addToPage(one, { x: 40, y: 492, width: 18, height: 18, borderWidth: 0 });
  check.addToPage(two, { x: 40, y: 520, width: 18, height: 18, borderWidth: 0 });
  const radio = form.createRadioGroup("card.pickup");
  radio.acroField.dict.set(key("TU"), PDFString.of("Collect at"));
  for (const [index, option] of ["Desk", "Locker", "Mail"].entries()) {
    radio.addOptionToPage(option, split && index === 2 ? two : one, {
      x: 40 + index * 42, y: 435, width: 14, height: 14,
    });
  }
  radio.select("Desk");
  const locked = form.createCheckBox("office");
  locked.addToPage(one);
  locked.enableReadOnly();
  const next = form.createButton("next");
  next.addToPage("Next", one);
  // Exercise an author-supplied state, including the same named control
  // on both pages. It is not necessarily /Yes, /On or the visible label.
  for (const widget of check.acroField.getWidgets()) {
    const states = widget.dict.lookup(key("AP"), PDFDict).lookup(key("N"), PDFDict);
    const mark = states.get(key("Yes"));
    if (!mark) throw new Error("Missing check mark");
    states.set(key("Subscribed"), mark);
    states.delete(key("Yes"));
  }
  return { pdf, radio, check };
}

function save(pdf: PDFDocument) {
  return pdf.save({ updateFieldAppearances: false });
}

describe("form button input", () => {
  test("maps labels and states distinctly, omitting read-only and push buttons", async () => {
    const { pdf } = await fixture();
    const fields = formWidgetsByPage(await PDFDocument.load(await save(pdf)));
    expect(fields.get(0)).toMatchObject([
      { kind: "checkbox", label: "Send reminders", value: false, rect: { x: 40, y: 492, w: 18, h: 18 } },
      { kind: "radio", label: "Collect at — Desk", value: "/0", option: "/0" },
      { kind: "radio", label: "Collect at — Locker", value: "/0", option: "/1" },
      { kind: "radio", label: "Collect at — Mail", value: "/0", option: "/2" },
    ]);
    expect(fields.get(1)).toMatchObject([{ kind: "checkbox", value: false, name: "card.reminders" }]);
  });

  test("never takes over a scripted, ambiguous, split or inconsistent group", async () => {
    for (const variant of ["action", "additional", "duplicate", "split", "state", "in-unison"]) {
      const { pdf, radio } = await fixture(variant === "split");
      const [, locker] = radio.acroField.getWidgets();
      if (!locker) throw new Error("Missing option");
      if (variant === "action") locker.dict.set(key("A"), pdf.context.obj({ S: "JavaScript" }));
      if (variant === "additional") radio.acroField.dict.set(key("AA"), pdf.context.obj({ U: { S: "JavaScript" } }));
      if (variant === "state") locker.setAppearanceState(key("1"));
      if (variant === "in-unison") {
        radio.acroField.dict.set(key("Ff"), PDFNumber.of(AcroButtonFlags.Radio | AcroButtonFlags.RadiosInUnison));
      }
      if (variant === "duplicate") {
        const states = locker.dict.lookup(key("AP"), PDFDict).lookup(key("N"), PDFDict);
        const mark = states.get(key("1"));
        if (!mark) throw new Error("Missing radio appearance");
        states.set(key("2"), mark);
        states.delete(key("1"));
      }
      const result = [...formWidgetsByPage(pdf).values()].flat();
      expect(result.map(field => field.kind).join(","), variant).toBe("checkbox,checkbox");
    }
  });

  test("validates saved kinds and PDF option names in current and historical edits", () => {
    const valid = { pages, overlays: [], formEdits: [reminders, byMail] };
    const invalid = [
      [reminders, reminders], [{ ...reminders, value: 1 }], [{ ...byMail, value: null }],
      [{ ...byMail, value: "/Off" }], [{ ...byMail, value: "/two words" }],
      [{ ...byMail, value: "Mail" }], [{ ...byMail, value: "/0/1" }],
    ];
    const saved: unknown = sanitizeHistory([valid, ...invalid.map(formEdits => ({ ...valid, formEdits }))]);
    expect(saved).toEqual([valid]);
  });
});

describe("saving AcroForm buttons", () => {
  test("sets the actual author-defined state on both twins and clears radio siblings", async () => {
    const { pdf } = await fixture();
    const input = await save(pdf);
    const { bytes } = await exportPdf(input, model([reminders, byMail]));
    const reopened = await PDFDocument.load(bytes);
    const check = reopened.getForm().getCheckBox("card.reminders");
    expect(check.isChecked()).toBe(true);
    expect(check.acroField.getValue().asString()).toBe("/Subscribed");
    expect(check.acroField.getWidgets().map(widget => widget.getAppearanceState()?.asString()))
      .toEqual(["/Subscribed", "/Subscribed"]);
    const radio = reopened.getForm().getRadioGroup("card.pickup");
    expect(radio.getSelected()).toBe("Mail");
    expect(radio.acroField.getWidgets().map(widget => widget.getAppearanceState()?.asString()))
      .toEqual(["/Off", "/Off", "/2"]);
    expect((await PDFDocument.load(input)).getForm().getRadioGroup("card.pickup").getSelected()).toBe("Desk");
  });

  test("unchecks even without an Off appearance and keeps only the selected page", async () => {
    const { pdf, check } = await fixture();
    check.check();
    for (const widget of check.acroField.getWidgets()) {
      widget.dict.lookup(key("AP"), PDFDict).lookup(key("N"), PDFDict).delete(key("Off"));
    }
    const input = await save(pdf);
    const fields = formWidgetsByPage(await PDFDocument.load(input));
    expect(fields.get(1)).toMatchObject([{ kind: "checkbox", value: true }]);
    const edited = model([{ ...reminders, value: false }, byMail], pages.slice(1));
    const saved = await PDFDocument.load((await exportPdf(input, edited)).bytes);
    const box = saved.getForm().getCheckBox("card.reminders");
    expect(box.isChecked()).toBe(false);
    expect(box.acroField.getWidgets()).toHaveLength(1);
    expect(box.acroField.getWidgets()[0]?.getAppearanceState()?.asString()).toBe("/Off");
    expect(saved.getForm().getFieldMaybe("card.pickup")).toBeUndefined();
    const flat = await PDFDocument.load((await exportPdf(input, edited, { mode: "flatten" })).bytes);
    expect(flat.getForm().getFieldMaybe("card.reminders")).toBeUndefined();
  });

  test("flatten detaches changed buttons, preserving read-only and unrelated fields", async () => {
    const { pdf } = await fixture();
    const edited = model([reminders, byMail]);
    const input = await save(pdf);
    const flat = await PDFDocument.load((await exportPdf(input, edited, { mode: "flatten" })).bytes);
    for (const page of flat.getPages()) expect(page.node.Contents()).toBeDefined();
    expect(flat.getForm().getFieldMaybe("card.reminders")).toBeUndefined();
    expect(flat.getForm().getFieldMaybe("card.pickup")).toBeUndefined();
    expect(flat.getForm().getCheckBox("office").isReadOnly()).toBe(true);
    expect(flat.getForm().getButton("next")).toBeDefined();
    const stripped = await PDFDocument.load((await exportPdf(input, edited, { mode: "none" })).bytes);
    expect(stripped.getForm().getFields()).toHaveLength(0);
  });

  test("refuses forged or stale choices instead of selecting a different option", async () => {
    const { pdf } = await fixture();
    const input = await save(pdf);
    for (const entry of [
      { ...reminders, name: "card.pickup" }, { ...byMail, value: "/9" }, { ...reminders, name: "office" },
      { kind: "text", name: "card.reminders", value: "Yes" },
    ]) {
      const edited = model([entry]);
      await expect(exportPdf(input, edited)).rejects.toBeInstanceOf(FormExportError);
    }
  });
});
