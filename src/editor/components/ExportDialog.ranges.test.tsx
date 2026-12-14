import "../../test/setupDom";
import userEvent from "@testing-library/user-event";
import { act, fireEvent, waitFor } from "@testing-library/react";
import { describe, expect, test } from "bun:test";
import { overlay } from "../../pdf/export/contentText/fixtures.test-support";
import { isFormFieldName } from "../../pdf/forms/model";
import type { CalloutOverlay, TextOverlay } from "../../pdf/model/types";
import {
  ExportDialog,
  editorStore,
  exportCalls,
  fixture,
  page,
  render,
  saveCalls,
  setupExportDialogTests,
} from "../../test/exportDialog";

describe("Custom page exports", () => {
  setupExportDialogTests();

  test("explains which mode preserves a filled form without warning about unrelated text boxes", () => {
    const name = "member.name";
    if (!isFormFieldName(name)) throw new Error("Invalid form fixture");
    editorStore.setState({
      model: {
        pages: [page],
        overlays: [overlay({ pageId: page.id, text: "Café" })],
        formEdits: [{ name, kind: "text", value: "山田はな" }],
      },
    });
    const view = render(<ExportDialog open onClose={() => undefined} />);
    expect(view.getByRole("radio", { name: /Editable annotations .*form fields.*edit/i })).toBeDefined();
    expect(view.getByRole("radio", { name: /Flatten into page .*fields.*part of the page/i })).toBeDefined();
    expect(view.getByRole("radio", { name: /Original only .*remove.*form fields/i })).toBeDefined();
    expect(view.queryByText(/text boxes|callouts|CJK/i)).toBeNull();
    fireEvent.click(view.getByRole("radio", { name: /Small file/ }));
    expect(view.getByText(/Editable annotations.*Standard/)).toBeDefined();
  });

  const extra = { ...page, id: "page-2", sourceIndex: 1 };
  const text: TextOverlay = {
    id: "pickup", type: "text", pageId: extra.id, text: "郵送してください",
    rect: { x: 36, y: 124, w: 394, h: 51 }, fontSize: 16, color: "#143366",
    bold: false, align: "left", fontFamily: "sans",
  };
  const callout: CalloutOverlay = {
    ...text, type: "callout", text: "Retrait à 17 h",
    targetRects: [{ x: 20, y: 90, w: 100, h: 13 }],
  };

  test.each([text, callout])("associates the $type compatibility note with its option and pages", async (item) => {
    const user = userEvent.setup();
    editorStore.setState({
      model: { pages: [page, extra], overlays: [{ ...text, id: "ascii", pageId: page.id, text: "OK" }, item] },
    });
    const view = render(<ExportDialog open onClose={() => undefined} />);
    const warning = () => view.queryByRole("radio", { name: /Editable annotations .*text boxes.*callouts/i });
    expect(warning()).not.toBeNull();
    fireEvent.click(view.getByRole("radio", { name: /Flatten into page/ }));
    expect(warning()).not.toBeNull();
    fireEvent.click(view.getByRole("radio", { name: /Current page only/ }));
    expect(warning()).toBeNull();
    act(() => editorStore.setState({ activePageId: extra.id }));
    expect(warning()).not.toBeNull();
    fireEvent.click(view.getByRole("radio", { name: /Custom range/ }));
    expect(warning()).toBeNull();
    const input = view.getByRole("textbox", { name: "Custom range" });
    await user.clear(input);
    await user.type(input, "2, 5");
    expect(warning()).toBeNull();
    await user.clear(input);
    await user.type(input, "2");
    expect(warning()).not.toBeNull();
  });

  test("a custom export starts empty and explains invalid ranges beside the field", async () => {
    const user = userEvent.setup();
    const view = render(<ExportDialog open onClose={() => undefined} />);
    fireEvent.click(view.getByRole("radio", { name: /Custom range/ }));
    const input = view.getByRole("textbox", { name: "Custom range" });
    const submit = view.getByRole("button", { name: "Export PDF" });
    const hint = () => document.getElementById(input.getAttribute("aria-describedby") ?? "")?.textContent;
    expect(input instanceof HTMLInputElement && input.value).toBe("");
    expect(input.getAttribute("aria-invalid")).not.toBe("true");
    expect(submit.hasAttribute("disabled")).toBe(true);

    await user.clear(input);
    await user.type(input, "900");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(hint()).toContain("900");
    expect(submit.hasAttribute("disabled")).toBe(true);
    await user.clear(input);
    await user.type(input, "1, cover");
    expect(hint()).toContain("cover");
    expect(submit.hasAttribute("disabled")).toBe(true);
    fireEvent.click(submit);
    expect(saveCalls).toHaveLength(0);

    fireEvent.click(view.getByRole("radio", { name: /Current page only/ }));
    expect(submit.hasAttribute("disabled")).toBe(false);
    fireEvent.click(view.getByRole("radio", { name: /Custom range/ }));
    expect(submit.hasAttribute("disabled")).toBe(true);
    const restored = view.getByRole("textbox", { name: "Custom range" });
    expect(restored instanceof HTMLInputElement && restored.value).toBe("1, cover");
    await user.clear(restored);
    await user.type(restored, "1");
    expect(restored.getAttribute("aria-invalid")).not.toBe("true");
    expect(submit.hasAttribute("disabled")).toBe(false);
  });

  test("shows the actual pages before saving a reversed, overlapping selection", async () => {
    const pages = Array.from({ length: 8 }, (_, i) => ({ ...page, id: `p${i}`, sourceIndex: i }));
    editorStore.setState({ model: { pages, overlays: [] } });
    const user = userEvent.setup();
    const view = render(<ExportDialog open onClose={() => undefined} />);
    fireEvent.click(view.getByRole("radio", { name: /Custom range/ }));
    const input = view.getByRole("textbox", { name: "Custom range" });
    await user.clear(input);
    await user.type(input, "８， 4–2, ３");
    const hint = document.getElementById(input.getAttribute("aria-describedby") ?? "");
    expect(hint?.textContent).toContain("4 pages");
    expect(hint?.textContent).toContain("2–4, 8");
    fireEvent.click(view.getByRole("button", { name: "Export PDF" }));
    await waitFor(() => expect(saveCalls).toHaveLength(1));
  });

  test("an invalid edit during preparation discards the pending save", async () => {
    let finish: () => void;
    fixture.runExport = () => new Promise((resolve) => {
      finish = () => resolve({ bytes: Uint8Array.of(51), lostChars: 0 });
    });
    const user = userEvent.setup();
    const view = render(<ExportDialog open onClose={() => undefined} />);
    fireEvent.click(view.getByRole("radio", { name: /Custom range/ }));
    const input = view.getByRole("textbox", { name: "Custom range" });
    await user.clear(input);
    await user.type(input, "1");
    fireEvent.click(view.getByRole("button", { name: "Export PDF" }));
    await waitFor(() => expect(exportCalls).toContain("original"));
    await user.clear(input);
    await user.type(input, "1, 900");
    await act(async () => finish());
    const submit = await view.findByRole("button", { name: "Export PDF" });
    expect(submit.hasAttribute("disabled")).toBe(true);
    expect(view.queryByRole("alert")).toBeNull();
    expect(saveCalls).toHaveLength(0);
    expect(input.getAttribute("aria-invalid")).toBe("true");
  });

  test("a reviewed custom selection expires when a selected page disappears", async () => {
    const extra = { ...page, id: "extra", sourceIndex: 1 };
    editorStore.setState({ model: { pages: [page, extra], overlays: [] } });
    fixture.runExport = async () => ({ bytes: Uint8Array.of(17), lostChars: 2 });
    const user = userEvent.setup();
    const view = render(<ExportDialog open onClose={() => undefined} />);
    fireEvent.click(view.getByRole("radio", { name: /Custom range/ }));
    const input = view.getByRole("textbox", { name: "Custom range" });
    await user.clear(input);
    await user.type(input, "2");
    fireEvent.click(view.getByRole("button", { name: "Export PDF" }));
    await view.findByRole("button", { name: "Export with replacements" });
    act(() => editorStore.setState({ model: { pages: [page], overlays: [] } }));
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(view.queryByRole("button", { name: "Export with replacements" })).toBeNull();
    expect(view.getByRole("button", { name: "Export PDF" }).hasAttribute("disabled")).toBe(true);
    expect(saveCalls).toHaveLength(0);
  });
});
