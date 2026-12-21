import "../../test/setupDom";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import i18n from "../../i18n";
import { PasswordDialog } from "./PasswordDialog";

beforeEach(async () => {
  await i18n.changeLanguage("en");
});
afterEach(cleanup);

test("a fresh password challenge explains the rejection at the cleared field", () => {
  const props = {
    fileName: "Report.pdf",
    onSubmit: () => {},
    onClose: () => {},
  };
  const view = render(<PasswordDialog key="first" {...props} />);
  const field = () => view.getByLabelText("PDF password");
  expect(field().getAttribute("aria-invalid")).not.toBe("true");
  fireEvent.change(field(), { target: { value: "incorrect" } });

  view.rerender(<PasswordDialog key="retry" {...props} wrongPassword />);
  const retry = field();
  expect(document.activeElement === retry).toBe(true);
  expect(retry instanceof HTMLInputElement && retry.value === "").toBe(true);
  expect(retry.getAttribute("aria-invalid")).toBe("true");
  const message = document.getElementById(retry.getAttribute("aria-describedby") ?? "");
  expect(message?.textContent).toBe("Incorrect password. Please try again.");
});
