import { describe, expect, test } from "bun:test";
import type { DocumentModel, PageModel } from "../../pdf/model/types";
import { isModelClean } from "../../pdf/model/clean";
import { sanitizeHistory } from "../../storage/draftValidation";
import { chooseDraftRecovery, restoredDraftModel } from "../../workspace/intake/recovery";
import { exportModelForPages } from "../export/exportModel";
import { exportSnapshotKey } from "../export/exportStatus";
import { createPdfEditorStore } from "./store";
import { modelsEqual } from "./textDraft";

const pages: PageModel[] = [{ id: "sheet", sourceIndex: 0, widthPt: 612, heightPt: 792, rotation: 0 }];
const base: DocumentModel = { pages, overlays: [] };

function filled(value: string): DocumentModel {
  const [model] = sanitizeHistory([
    { ...base, formEdits: [{ kind: "text", name: "member.name", value }] },
  ]);
  if (!model || "kind" in model) throw new Error("A text-field edit must round-trip through a draft");
  return model;
}

describe("PDF form values belong to a document", () => {
  test("a field alone is a draft and has its own export identity, including a cleared value", () => {
    const lee = filled("Lee");
    expect(isModelClean(lee, pages)).toBe(false);
    expect(modelsEqual(base, lee)).toBe(false);
    expect(exportSnapshotKey(lee)).not.toBe(exportSnapshotKey(filled("Lea")));
    expect(exportSnapshotKey(filled(""))).not.toBe(exportSnapshotKey(base));
    expect(exportSnapshotKey({ ...base, formEdits: [] })).toBe(exportSnapshotKey(base));
    expect(exportModelForPages(lee, pages).formEdits).toEqual(lee.formEdits);
  });

  test("an unrelated page edit, undo and redo do not reset a saved value", () => {
    const store = createPdfEditorStore();
    store.setState({ model: base });
    const lee = filled("Lee");
    store.getState().commit(lee);
    store.getState().rotatePage("sheet", 90);
    expect(store.getState().model.formEdits).toEqual(lee.formEdits);
    store.getState().undo();
    expect(store.getState().model.formEdits).toEqual(lee.formEdits);
    store.getState().undo();
    expect(isModelClean(store.getState().model, pages)).toBe(true);
    store.getState().redo();
    expect(store.getState().model.formEdits).toEqual(lee.formEdits);
  });

  test("restore keeps field values and history from both the draft and a newer operation log", () => {
    const draft = { lastTouched: 1, model: filled("Lee"), history: [filled("Li")] };
    const log = { lastTouched: 2, model: filled("Emma") };
    const saved = chooseDraftRecovery(draft, null, pages, []);
    const latest = chooseDraftRecovery(draft, log, pages, []);
    expect(saved?.formEdits).toEqual(filled("Lee").formEdits);
    expect(latest?.formEdits).toEqual(filled("Emma").formEdits);
    expect(latest?.history).toEqual([filled("Li"), filled("Lee")]);
    const restored = restoredDraftModel({
      draftModelPages: pages, draftModelOverlays: [], draftModelFormEdits: latest?.formEdits,
    });
    expect(exportSnapshotKey(restored)).toEqual(exportSnapshotKey(filled("Emma")));
  });

  test("rejects unsafe, duplicate or unknown edits without dropping unrelated history", () => {
    const good = { kind: "text", name: "member.name", value: "Emma" };
    const invalid = [
      [good, good], [{ ...good, kind: "action" }], [{ ...good, name: "" }],
      [{ ...good, value: 11 }], [{ ...good, value: "\u0000" }],
      [{ ...good, name: "n".repeat(5000) }], [{ ...good, value: "x".repeat(100_000) }],
      [{ ...good, value: "\ud800" }], [null], null, { length: 0 },
    ];
    expect(sanitizeHistory([base, ...invalid.map((formEdits) => ({ ...base, formEdits })), filled("Emma")]))
      .toEqual([base, filled("Emma")]);
  });
});
