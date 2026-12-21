import "../../test/setupDom";
import { cleanup, fireEvent, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { useState } from "react";
import i18n from "../../i18n";
import { PDF_PAPER_COLOR_SWATCHES } from "../../design/pdfPaperTone";
import { PdfPaperColorSetting } from "./PdfPaperColorSetting";

beforeAll(async () => {
  await i18n.changeLanguage("en");
});

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

function Harness() {
  const [color, setColor] = useState("#efebd4");
  return (
    <>
      <output data-testid="value">{color}</output>
      <PdfPaperColorSetting color={color} onChange={setColor} />
    </>
  );
}

describe("PdfPaperColorSetting", () => {
  test("offers paper swatches, validates HEX, and reports safe lightening", async () => {
    const user = userEvent.setup();
    const view = render(<Harness />);

    await user.click(view.getByRole("button", { name: "#FDF6E3" }));
    expect(view.getByTestId("value").textContent).toBe("#fdf6e3");

    const input = view.getByRole("textbox", { name: "Custom HEX color" });
    await user.clear(input);
    await user.type(input, "not-a-color");
    await user.click(view.getByRole("button", { name: "Apply" }));
    expect(view.getByRole("alert").textContent).toContain("#RGB");
    expect(view.getByTestId("value").textContent).toBe("#fdf6e3");

    await user.clear(input);
    await user.type(input, "#173f35");
    await user.click(view.getByRole("button", { name: "Apply" }));
    expect(view.getByTestId("value").textContent).toBe("#173f35");
    expect(view.getByText(/Lightened automatically/)).toBeTruthy();

    await user.click(
      view.getByRole("button", { name: "Reset to Everforest paper" }),
    );
    expect(view.getByTestId("value").textContent).toBe("#efebd4");
  });

  test("exposes one clearly named group, roving keyboard swatch navigation, and retains focus across picks", async () => {
    const view = render(<Harness />);

    // Exactly one group named "Custom PDF paper color" (no identically named nested group).
    expect(view.getAllByRole("group", { name: "Custom PDF paper color" })).toHaveLength(1);

    const swatches = PDF_PAPER_COLOR_SWATCHES.map((hex) =>
      view.getByRole<HTMLButtonElement>("button", { name: hex.toUpperCase() }),
    );
    expect(swatches[0]!.tabIndex).toBe(0);
    expect(swatches.slice(1).every((button) => button.tabIndex === -1)).toBe(true);

    // Arrow keys move roving focus across swatches without changing selection until activated.
    swatches[0]!.focus();
    fireEvent.keyDown(swatches[0]!, { key: "ArrowRight" });
    expect(document.activeElement === swatches[1]).toBe(true);
    expect(swatches[1]!.tabIndex).toBe(0);
    expect(view.getByTestId("value").textContent).toBe("#efebd4");

    // Activating the focused swatch commits it and keeps focus on the same button (no remount).
    fireEvent.click(swatches[1]!);
    expect(view.getByTestId("value").textContent).toBe("#fdf6e3");
    expect(document.activeElement === swatches[1]).toBe(true);

    // End / Home jump cleanly across the swatch palette.
    fireEvent.keyDown(swatches[1]!, { key: "End" });
    expect(document.activeElement === swatches.at(-1)).toBe(true);
    fireEvent.keyDown(swatches.at(-1)!, { key: "Home" });
    expect(document.activeElement === swatches[0]).toBe(true);

    // HEX input remains directly usable and retains focus when submitting via Enter.
    const user = userEvent.setup();
    const hexInput = view.getByRole<HTMLInputElement>("textbox", { name: "Custom HEX color" });
    expect(hexInput.value).toBe("#FDF6E3");
    await user.clear(hexInput);
    await user.type(hexInput, "#f4ecd8{Enter}");
    expect(view.getByTestId("value").textContent).toBe("#f4ecd8");
    expect(hexInput.value).toBe("#F4ECD8");
    expect(document.activeElement === hexInput).toBe(true);
  });
});
