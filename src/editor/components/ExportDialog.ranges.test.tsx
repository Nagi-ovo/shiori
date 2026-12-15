import "../../test/setupDom";
import userEvent from "@testing-library/user-event";
import { act, fireEvent, waitFor } from "@testing-library/react";
import { describe, expect, test } from "bun:test";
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
