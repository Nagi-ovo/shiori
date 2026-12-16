import "../../test/setupDom";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import i18n from "../../i18n";
import { isFormFieldName } from "../../pdf/forms/model";
import type { PageModel } from "../../pdf/model/types";
import { createPdfEditorStore, EditorStoreContext } from "../store/store";
import type { PendingRestore } from "../../workspace/types";
import { RestoreDraftDialog } from "./RestoreDraftDialog";

afterEach(cleanup);

// An outstanding decision must own the dialog through storage errors and
// version changes. A repeat tap cannot discard a different saved copy.
const page: PageModel = { id: "p1", sourceIndex: 0, rotation: 0, widthPt: 612, heightPt: 792 };
const savedAt = new Date(2025, 6, 11, 16, 28, 19);

function prompt() {
  const editor = createPdfEditorStore();
  editor.setState({ model: { pages: [page, { ...page, id: "p2" }], overlays: [] } });
  const name = "field";
  if (!isFormFieldName(name)) throw new Error("Invalid fixture field");
  const actions: string[] = [];
  const sheet = (phase: PendingRestore["phase"]) => (
    <EditorStoreContext.Provider value={editor}>
      <RestoreDraftDialog
        draft={{
          phase, fileName: "report.pdf", lastTouched: savedAt.getTime(),
          draftModelPages: [page],
          draftModelOverlays: [{
            id: "mark", type: "highlight", pageId: page.id, color: "#ffff00", opacity: 0.5,
            rects: [{ x: 10, y: 20, w: 50, h: 12 }],
          }],
          draftModelFormEdits: [{ kind: "text", name, value: "private entry" }],
        }}
        onDecide={(action) => actions.push(action)}
      />
    </EditorStoreContext.Provider>
  );
  const view = render(sheet("ready"));
  return { ...view, actions, show: (phase: PendingRestore["phase"]) => view.rerender(sheet(phase)) };
}

test("the decision identifies each copy, including changes to form fields", () => {
  const { getAllByRole, container } = prompt();
  const [saved, local] = getAllByRole("definition").filter((item) => !item.querySelector("time"));
  expect(saved?.textContent).toContain(i18n.t("drafts.pages", { count: 1 }));
  expect(saved?.textContent).toContain(i18n.t("drafts.annotations", { count: 1 }));
  expect(saved?.textContent).toContain(i18n.t("drafts.fields", { count: 1 }));
  expect(local?.textContent).toContain(i18n.t("drafts.pages", { count: 2 }));
  expect(local?.textContent).toContain(i18n.t("drafts.annotations", { count: 0 }));
  expect(local?.textContent).toContain(i18n.t("drafts.fields", { count: 0 }));
  expect(container.textContent).not.toContain("private entry");
  expect(container.querySelector("time")?.dateTime).toBe(savedAt.toISOString());
});

test("checking blocks a second choice, Escape and close", () => {
  const { getByRole, getAllByRole, show, actions } = prompt();
  fireEvent.click(getByRole("button", { name: i18n.t("drafts.discard") }));
  fireEvent.click(getByRole("button", { name: i18n.t("drafts.discardConfirm") }));
  show("checking");
  expect(getByRole("status").textContent).toBe(i18n.t("drafts.checking"));
  for (const button of getAllByRole("button")) {
    expect(button.matches(":disabled")).toBe(true);
    fireEvent.click(button);
  }
  fireEvent.keyDown(window, { key: "Escape" });
  expect(actions).toEqual(["discard"]);
});

for (const phase of ["changed", "failed"] satisfies Array<PendingRestore["phase"]>) {
  test(phase + " requires a fresh choice and a new confirmation", () => {
    const { getByRole, queryByRole, show, actions } = prompt();
    const discard = () => fireEvent.click(getByRole("button", { name: i18n.t("drafts.discard") }));
    const approved = () => queryByRole("button", { name: i18n.t("drafts.discardConfirm") });
    discard();
    show("checking");
    show(phase);
    expect(document.activeElement).toBe(getByRole("alert"));
    expect(approved()).toBeNull();
    expect(queryByRole("button", { name: i18n.t("drafts.restore") })).toBeNull();
    fireEvent.click(getByRole("button", { name: i18n.t("drafts.review") }));
    expect(actions).toEqual(["review"]);
    show("ready");
    expect(approved()).toBeNull();
    discard();
    expect(approved()).toBeTruthy();
  });
}

test("when the other window removed the draft, Continue preserves the open copy", () => {
  const { getByRole, queryByRole, actions, show } = prompt();
  show("missing");
  expect(document.activeElement).toBe(getByRole("alert"));
  expect(queryByRole("button", { name: i18n.t("drafts.restore") })).toBeNull();
  expect(queryByRole("button", { name: i18n.t("drafts.discard") })).toBeNull();
  fireEvent.click(getByRole("button", { name: i18n.t("drafts.continue") }));
  expect(actions).toEqual(["dismiss"]);
});
