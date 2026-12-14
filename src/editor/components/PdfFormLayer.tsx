import { useRef, type ChangeEvent, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { appPdfEngine } from "../../pdf/engine/appEngine";
import { isFieldText, type FormEdit, type PdfChoiceWidget, type PdfFormWidget } from "../../pdf/forms/model";
import { pdfRectToDisplay } from "../../pdf/geometry/coords";
import { pdfRectToPageLocal } from "../../pdf/model/pageSpace";
import type { DocumentModel, PageModel } from "../../pdf/model/types";
import { mergeModel } from "../store/modelClone";
import { useEditorStore, useEditorStoreApi } from "../store/store";
import "./PdfFormLayer.css";

type PageProps = { page: PageModel; scale: number };
type ControlProps = PageProps & { field: PdfFormWidget };

function placement({ field, page, scale }: ControlProps): CSSProperties {
  const rect = pdfRectToPageLocal(page, field.rect);
  const box = pdfRectToDisplay(rect, page.widthPt, page.heightPt, page.rotation, scale);
  const width = rect.w * scale;
  const height = rect.h * scale;
  const bounds = {
    left: box.x + (box.w - width) / 2, top: box.y + (box.h - height) / 2,
    width, height, transform: `rotate(${page.rotation}deg)`,
  };
  if (field.kind !== "text" && field.kind !== "choice") return bounds;
  return {
    ...bounds,
    fontSize: field.fontSize * scale, fontWeight: field.bold ? 700 : 400,
    paddingInline: field.kind === "text" ? Math.min(width / 5, scale * 1.5) : undefined,
    paddingBlock: field.multiline ? Math.min(height / 8, scale * 1.5) : 0,
    textAlign: field.align,
  };
}

// A single keystroke is already visible to autosave and export. Coalesce
// subsequent keystrokes only while we still own the latest history step.
function useFormChange(field: PdfFormWidget) {
  const store = useEditorStoreApi();
  const last = useRef<DocumentModel | null>(null);
  const endEdit = () => { last.current = null; };
  const change = (next: FormEdit) => {
    const { model, commit } = store.getState();
    const formEdits: FormEdit[] = (model.formEdits ?? []).filter(edit => edit.name !== field.name);
    if (next.value !== field.value) formEdits.push(next);
    if (next.kind === "text" && model === last.current) {
      store.setState({ model: mergeModel(model, { formEdits }) });
    } else {
      commit({ formEdits });
    }
    last.current = store.getState().model;
  };
  return { endEdit, change };
}

type TextInput = HTMLInputElement | HTMLTextAreaElement;

function exitField(event: KeyboardEvent<TextInput | HTMLSelectElement>) {
  if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
  event.preventDefault();
  event.stopPropagation();
  event.currentTarget.blur();
}

// A real option may submit the empty string. Use its position only in the
// native menu and keep the author's code in the draft, never the position.
function ChoiceOptions({ field, unavailable }: { field: PdfChoiceWidget; unavailable: boolean }) {
  const { t } = useTranslation();
  return <>
    {(unavailable || field.value === null) &&
      <option value="" disabled>{unavailable ? t("pdfForm.unavailable") : t("pdfForm.unset")}</option>}
    {field.options.map(({ label }, index) =>
      <option key={index} value={index}>{label.trim() || t("pdfForm.blank")}</option>,
    )}
  </>;
}

function FieldControl(props: ControlProps) {
  const { page, field } = props;
  const store = useEditorStoreApi();
  const active = useEditorStore(state => state.tool === "select");
  const edit = useEditorStore(state => state.model.formEdits?.find(item =>
    item.name === field.name && item.kind === field.kind));
  const { change, endEdit } = useFormChange(field);
  const control = {
    className: "shioriFormField",
    style: placement(props),
    "data-changed": edit !== undefined,
    "aria-label": field.label,
    title: field.label,
    autoComplete: "off",
    disabled: !active,
    onFocus: () => {
      const state = store.getState();
      state.setActivePage(page.id);
      if (state.selectedIds.length) state.setSelected([]);
    },
    onBlur: endEdit,
    onKeyDown: exitField,
  };
  const { name } = field;
  if (field.kind === "checkbox") {
    return <input
      {...control}
      type="checkbox"
      checked={edit?.kind === "checkbox" ? edit.value : field.value}
      onChange={event => change({ name, kind: "checkbox", value: event.currentTarget.checked })}
    />;
  }
  if (field.kind === "radio") {
    const selected = edit?.kind === "radio" ? edit.value : field.value;
    return <input
      {...control}
      type="radio"
      name={page.id + ":" + name}
      checked={selected === field.option}
      onChange={() => change({ name, kind: "radio", value: field.option })}
    />;
  }
  if (field.kind === "choice") {
    const value = edit?.kind === "choice" ? edit.value : field.value;
    const index = field.options.findIndex(option => option.value === value);
    const unavailable = index < 0 && value !== null;
    return <select
      {...control}
      aria-invalid={unavailable || undefined}
      data-blank={!unavailable && !field.options[index]?.label.trim()}
      data-arrow={field.rect.w * props.scale >= 40 && field.rect.h * props.scale >= 16}
      value={index < 0 ? "" : index}
      onChange={event => {
        const token = event.currentTarget.value;
        const option = token && field.options[Number(token)];
        if (option) change({ name, kind: "choice", value: option.value });
      }}
    >
      <ChoiceOptions field={field} unavailable={unavailable} />
    </select>;
  }
  const text = {
    ...control,
    spellCheck: false,
    maxLength: field.maxLength,
    value: edit?.kind === "text" ? edit.value : field.value,
    onChange: (event: ChangeEvent<TextInput>) => {
      const { value } = event.currentTarget;
      if (isFieldText(value) && value.length <= field.maxLength) change({ name, kind: "text", value });
    },
  };
  return field.multiline
    ? <textarea {...text} />
    : <input {...text} type="text" />;
}

function keepFieldGesture(event: PointerEvent<HTMLDivElement>) {
  event.stopPropagation();
}

/** Below annotations, above the page's text. Native fields keep the
 * browser's text editing, IME, touch selection and focus traversal. */
export function PdfFormLayer({ page, scale }: PageProps) {
  const doc = useEditorStore(state => state.opened?.doc);
  const fields = doc && appPdfEngine.pageFormWidgets?.(doc, page.sourceIndex);
  if (!fields?.length) return null;
  return (
    <div
      className="shioriFormLayer"
      onPointerDown={keepFieldGesture}
      onPointerMove={keepFieldGesture}
      onPointerUp={keepFieldGesture}
      onPointerCancel={keepFieldGesture}
    >
      {fields.map((field, index) =>
        <FieldControl key={page.id + ":" + index} field={field} page={page} scale={scale} />,
      )}
    </div>
  );
}
