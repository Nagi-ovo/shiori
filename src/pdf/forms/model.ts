import type { PdfRect } from "../model/types";

/** The fully qualified field name in this PDF. Object numbers may change
 * when pages are appended, and multiple widgets can share one value. */
export type FormFieldName = string & { readonly __brand: "FormFieldName" };
export const MAX_FIELD_TEXT = 32_768;
export const MAX_FORM_WIDGETS = 10_000;

export type FormEdit = {
  readonly kind: "text";
  readonly name: FormFieldName;
  readonly value: string;
};

export type PdfFormWidget = FormEdit & {
  readonly label: string;
  /** Original PDF user space, before subtracting the page's crop origin. */
  readonly rect: PdfRect;
  readonly multiline: boolean;
  readonly maxLength: number;
  readonly fontSize: number;
  readonly bold: boolean;
  readonly align: "left" | "center" | "right";
};

export type FormWidgetsByPage = ReadonlyMap<number, readonly PdfFormWidget[]>;

/** Keep private field names and values out of diagnostics. */
export class FormExportError extends Error {
  constructor(reason: "invalid" | "font" | "overflow") {
    super("form-" + reason);
    this.name = "FormExportError";
  }
}

export function isFieldText(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_FIELD_TEXT &&
    !value.includes("\0") && !/[\ud800-\udfff]/u.test(value);
}

export function isFormFieldName(value: unknown): value is FormFieldName {
  return isFieldText(value) && value.length <= 4096 && value.trim().length > 0;
}

function isEdit(value: unknown): value is FormEdit {
  return typeof value === "object" && value !== null &&
    "kind" in value && value.kind === "text" &&
    "name" in value && isFormFieldName(value.name) &&
    "value" in value && isFieldText(value.value);
}

export function isFormEdits(value: unknown): value is readonly FormEdit[] {
  if (!Array.isArray(value) || value.length > MAX_FORM_WIDGETS) return false;
  const names = new Set<FormFieldName>();
  for (const entry of value) {
    if (!isEdit(entry) || names.has(entry.name)) return false;
    names.add(entry.name);
  }
  return true;
}
