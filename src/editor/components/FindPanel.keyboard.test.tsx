import "../../test/setupDom";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { useState } from "react";
import i18n from "../../i18n";
import type { PageModel } from "../../pdf/model/types";
import { fakePdfDocument, withFakePdfEngine } from "../../test/fakePdfEngine";
import { createPdfEditorStore, EditorStoreContext } from "../store/store";
import { FindPanel } from "./FindPanel";
import { NumField } from "./ui";
import { WorkspaceSwitcher } from "./WorkspaceSwitcher";

const pages: PageModel[] = [
  { id: "cover", sourceIndex: 0, rotation: 0, widthPt: 612, heightPt: 792 },
  { id: "summary", sourceIndex: 1, rotation: 0, widthPt: 612, heightPt: 792 },
];

withFakePdfEngine({
  pageText: async () => ({
    content: {
      items: [{
        str: "Annual report", dir: "ltr", transform: [10, 0, 0, 10, 60, 450],
        width: 70, height: 10, fontName: "f", hasEOL: false,
      }],
      styles: {},
      lang: null,
    },
    glyphs: null,
    fontNames: new Map(),
    faceFamilies: new Map(),
  }),
});

beforeEach(async () => {
  await i18n.changeLanguage("en");
});

afterEach(cleanup);

async function findReport() {
  const doc = fakePdfDocument();
  function Report() {
    const [open, setOpen] = useState(true);
    return <FindPanel doc={doc} pages={pages} open={open} onClose={() => setOpen(false)} />;
  }
  const view = render(
    <EditorStoreContext.Provider value={createPdfEditorStore()}>
      <Report />
    </EditorStoreContext.Provider>,
  );
  const input = view.getByRole("textbox");
  if (!(input instanceof HTMLInputElement)) throw new Error("Expected a Find field");
  await waitFor(() => expect(document.activeElement === input).toBe(true));
  const user = userEvent.setup();
  await user.type(input, "report");
  const status = await view.findByText("1 / 2 matches");
  await user.tab();
  await user.tab({ shift: true });
  await user.keyboard("{Control>}a{/Control}");
  return { input, status, user };
}

function mountSwitcher() {
  return render(
    <WorkspaceSwitcher
      items={[
        { id: "report", title: "Report.pdf", kind: "pdf", thumbKey: "report" },
        { id: "book", title: "Book.pdf", kind: "pdf", thumbKey: "book" },
      ]}
      onCommit={() => { throw new Error("Cancel must leave the report active"); }}
    />,
  );
}

for (const order of ["before", "after"]) {
  test(`Escape returns to the selected query with the file switcher mounted ${order} Find`, async () => {
    if (order === "before") mountSwitcher();
    const { input, status, user } = await findReport();
    if (order === "after") mountSwitcher();
    await user.keyboard("{Control>}{Tab}");
    const list = document.activeElement;
    if (!(list instanceof HTMLElement)) throw new Error("Missing switcher focus");
    expect(list.getAttribute("role")).toBe("listbox");
    await user.keyboard("{Escape}{/Control}");
    expect(list.isConnected).toBe(false);
    expect(document.activeElement === input).toBe(true);
    expect(input.value.slice(input.selectionStart ?? 0, input.selectionEnd ?? 0)).toBe("report");
    fireEvent.keyDown(input, { key: "F3" });
    expect(status.textContent).toBe("2 / 2 matches");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(input.isConnected).toBe(false);
  });
}

test("stepping through files leaves the search at the same match", async () => {
  const { input, status, user } = await findReport();
  const switcher = mountSwitcher();
  await user.keyboard("{Control>}{Tab}");
  const list = switcher.getByRole("listbox");
  for (const key of ["ArrowDown", "ArrowUp", "F3", "g"]) {
    fireEvent.keyDown(list, { key, ctrlKey: key === "g" });
    expect(status.textContent).toBe("1 / 2 matches");
  }
  fireEvent.keyDown(list, { key: "ArrowLeft" });
  expect(switcher.getByRole("option", { selected: true }).textContent).toContain("Report.pdf");
  await user.keyboard("{Escape}{/Control}");
  fireEvent.keyDown(input, { key: "g", ctrlKey: true });
  expect(status.textContent).toBe("2 / 2 matches");
});

test("a dialog that has just opened owns keys still targeted at the Find field", async () => {
  const { input, status } = await findReport();
  const dialog = render(<div role="dialog" aria-modal="true">Review</div>);
  fireEvent.keyDown(input, { key: "Enter" });
  expect(status.textContent).toBe("1 / 2 matches");
  fireEvent.keyDown(input, { key: "Escape" });
  expect(input.isConnected).toBe(true);
  dialog.unmount();
  fireEvent.keyDown(input, { key: "Enter" });
  expect(status.textContent).toBe("2 / 2 matches");
});

for (const signal of ["composing", "finishing composition", "already handled"]) {
  test(`Find leaves the query and match alone while input is ${signal}`, async () => {
    const { input, status } = await findReport();
    for (const key of ["Enter", "ArrowDown", "ArrowUp", "F3", "g", "Escape"]) {
      const event = new KeyboardEvent("keydown", {
        key, ctrlKey: key === "g", bubbles: true, cancelable: true,
        isComposing: signal === "composing",
        keyCode: signal === "finishing composition" ? 229 : 0,
      });
      if (signal === "already handled") event.preventDefault();
      fireEvent(input, event);
      expect(event.defaultPrevented).toBe(signal === "already handled");
      expect(input.isConnected).toBe(true);
      expect(status.textContent).toBe("1 / 2 matches");
    }
    fireEvent.keyDown(input, { key: "Enter" });
    expect(status.textContent).toBe("2 / 2 matches");
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    expect(status.textContent).toBe("1 / 2 matches");
  });
}

test("Escape cancels a typed width before leaving the field with Find open", async () => {
  const { input, status, user } = await findReport();
  const widths: number[] = [];
  const field = render(<NumField label="Width" value={144} onCommit={value => widths.push(value)} />);
  await user.click(field.getByRole("button", { name: "Width: 144" }));
  const width = field.getByRole("textbox", { name: "Width" });
  expect(document.activeElement === width).toBe(true);
  await user.keyboard("224");
  expect(field.getByDisplayValue("224") === width).toBe(true);
  await user.keyboard("{Escape}");
  await user.tab();
  expect(widths).toEqual([]);
  expect(input.isConnected).toBe(true);
  expect(status.textContent).toBe("1 / 2 matches");
  await user.click(await field.findByRole("button", { name: "Width: 144" }));
  await user.keyboard("224{Enter}");
  expect(widths).toEqual([224]);
  expect(status.textContent).toBe("1 / 2 matches");
});

test("a focused width control gets its own arrows and Find keeps its shortcuts", async () => {
  const { status } = await findReport();
  function Width() {
    const [width, setWidth] = useState(144);
    return <NumField
      label="Width"
      value={width}
      onPlus={() => setWidth(width + 4)}
      onCommit={setWidth}
    />;
  }
  const view = render(<Width />);
  const control = view.getByRole("button", { name: "Width: 144" });
  control.focus();
  fireEvent.keyDown(control, { key: "ArrowUp" });
  expect(control.textContent).toBe("148");
  expect(status.textContent).toBe("1 / 2 matches");
  fireEvent.keyDown(control, { key: "F3" });
  expect(status.textContent).toBe("2 / 2 matches");
  fireEvent.keyDown(control, { key: "g", ctrlKey: true, shiftKey: true });
  expect(status.textContent).toBe("1 / 2 matches");
});

test("modifying the selection with Shift and arrows does not step through matches", async () => {
  const { input, status } = await findReport();
  for (const key of ["ArrowUp", "ArrowDown"]) {
    expect(fireEvent.keyDown(input, { key, shiftKey: true })).toBe(true);
    expect(status.textContent).toBe("1 / 2 matches");
  }
  fireEvent.keyDown(input, { key: "ArrowDown" });
  expect(status.textContent).toBe("2 / 2 matches");
});

test("a menu can dismiss itself without closing the PDF search", async () => {
  const { input, status } = await findReport();
  const menu = render(<div role="menu"><button role="menuitem">Open</button></div>);
  const choice = menu.getByRole("menuitem");
  choice.focus();
  expect(fireEvent.keyDown(choice, { key: "Escape" })).toBe(true);
  expect(input.isConnected).toBe(true);
  expect(status.textContent).toBe("1 / 2 matches");
});

test("Ctrl+G over the document advances Find without also requesting Go to page", async () => {
  const { input, status } = await findReport();
  input.blur();
  let reachedWindow = false;
  const handlePageKey = () => { reachedWindow = true; };
  window.addEventListener("keydown", handlePageKey);
  try {
    expect(fireEvent.keyDown(document.body, { key: "g", ctrlKey: true })).toBe(false);
    expect(status.textContent).toBe("2 / 2 matches");
    expect(reachedWindow).toBe(false);
    expect(fireEvent.keyDown(document.body, { key: "Escape" })).toBe(false);
    expect(input.isConnected).toBe(false);
    expect(fireEvent.keyDown(document.body, { key: "g", ctrlKey: true })).toBe(true);
    expect(reachedWindow).toBe(true);
  } finally {
    window.removeEventListener("keydown", handlePageKey);
  }
});
