import type { PdfRect } from "../model/types";

/** The fully qualified field name in this PDF. Object numbers may change
 * when pages are appended, and multiple widgets can share one value. */
export type FormFieldName = string & { readonly __brand: "FormFieldName" };
export const MAX_FIELD_TEXT = 32_768;
export const MAX_FORM_WIDGETS = 10_000;

/** An encoded PDF appearance name, including the leading slash. /Opt
 * strings are labels and are not valid substitutes for these identifiers. */
export type ButtonState = string & { readonly __brand: "ButtonState" };
/** The underlying string of a choice. A blank code is a real option. */
export type ChoiceValue = string & { readonly __brand: "ChoiceValue" };

type FieldValue<K extends string, V> = {
  readonly kind: K;
  readonly name: FormFieldName;
  readonly value: V;
};

type TextEdit = FieldValue<"text", string>;
type CheckEdit = FieldValue<"checkbox", boolean>;
export type FormEdit = TextEdit | CheckEdit | FieldValue<"radio", ButtonState> | FieldValue<"choice", ChoiceValue>;

type Widget = {
  readonly label: string;
  /** Original PDF user space, before subtracting the page's crop origin. */
  readonly rect: PdfRect;
};

type TextStyle = {
  readonly fontSize: number;
  readonly bold: boolean;
  readonly align: "left" | "center" | "right";
};

export type PdfTextWidget = Widget & TextStyle & TextEdit & {
  readonly multiline: boolean;
  readonly maxLength: number;
};

export type ChoiceOption = { readonly value: ChoiceValue; readonly label: string };
export type PdfChoiceWidget = Widget & TextStyle & FieldValue<"choice", ChoiceValue | null> & {
  readonly multiline: false;
  readonly options: readonly ChoiceOption[];
};

export type PdfButtonWidget = Widget & (CheckEdit |
  (FieldValue<"radio", ButtonState | null> & { readonly option: ButtonState }));
export type PdfFormWidget = PdfTextWidget | PdfChoiceWidget | PdfButtonWidget;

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

export function isButtonState(value: unknown): value is ButtonState {
  if (typeof value !== "string" || value === "/Off" || !/^\/[!-~]{1,1024}$/.test(value)) return false;
  return !/[/()[\]<>%{}]|#(?![0-9A-F]{2})/.test(value.slice(1));
}

export function isChoiceText(value: unknown): value is string {
  return isFieldText(value) && value.length <= 512 &&
    !/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(value);
}

export function isChoiceValue(value: unknown): value is ChoiceValue {
  return isChoiceText(value);
}

function isEdit(entry: unknown): entry is FormEdit {
  if (!entry || typeof entry !== "object" || !("name" in entry) || !isFormFieldName(entry.name) ||
    !("value" in entry) || !("kind" in entry)) return false;
  switch (entry.kind) {
    case "text": return isFieldText(entry.value);
    case "checkbox": return typeof entry.value === "boolean";
    case "radio": return isButtonState(entry.value);
    case "choice": return isChoiceValue(entry.value);
    default: return false;
  }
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
