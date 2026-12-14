import { useRef, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { appPdfEngine } from "../../pdf/engine/appEngine";
import { isFieldText, type FormEdit, type PdfFormWidget } from "../../pdf/forms/model";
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
  return {
    left: box.x + (box.w - width) / 2, top: box.y + (box.h - height) / 2,
    width, height, transform: `rotate(${page.rotation}deg)`,
    fontSize: field.fontSize * scale, fontWeight: field.bold ? 700 : 400,
    paddingInline: Math.min(width / 5, scale * 1.5),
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
  const change = (value: string) => {
    if (!isFieldText(value) || value.length > field.maxLength) return;
    const { model, commit } = store.getState();
    const formEdits: FormEdit[] = (model.formEdits ?? []).filter(edit => edit.name !== field.name);
    if (value !== field.value) formEdits.push({ kind: "text", name: field.name, value });
    if (model === last.current) {
      store.setState({ model: mergeModel(model, { formEdits }) });
    } else {
      commit({ formEdits });
    }
    last.current = store.getState().model;
  };
  return { endEdit, change };
}

type TextInput = HTMLInputElement | HTMLTextAreaElement;

function exitField(event: KeyboardEvent<TextInput>) {
  if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
  event.preventDefault();
  event.stopPropagation();
  event.currentTarget.blur();
}

function FieldControl(props: ControlProps) {
  const { page, field } = props;
  const store = useEditorStoreApi();
  const active = useEditorStore(state => state.tool === "select");
  const edit = useEditorStore(state => state.model.formEdits?.find(item => item.name === field.name));
  const { change, endEdit } = useFormChange(field);
  const control = {
    className: "shioriFormField",
    style: placement(props),
    "data-changed": edit !== undefined,
    "aria-label": field.label,
    title: field.label,
    maxLength: field.maxLength,
    autoComplete: "off",
    spellCheck: false,
    disabled: !active,
    value: edit?.value ?? field.value,
    onFocus: () => {
      const state = store.getState();
      state.setActivePage(page.id);
      if (state.selectedIds.length) state.setSelected([]);
    },
    onBlur: endEdit,
    onKeyDown: exitField,
  };
  return field.multiline
    ? <textarea {...control} onChange={event => change(event.currentTarget.value)} />
    : <input {...control} type="text" onChange={event => change(event.currentTarget.value)} />;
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
