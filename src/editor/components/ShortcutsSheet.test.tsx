import "../../test/setupDom";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { useState } from "react";
import i18n from "../../i18n";
import { IS_MAC } from "../../platform/keys";
import { ShortcutsSheet } from "./ShortcutsSheet";

beforeEach(async () => {
  await i18n.changeLanguage("en");
});
afterEach(cleanup);

function Reader() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button onClick={() => setOpen(true)}>Help</button>
      <ShortcutsSheet open={open} onClose={() => setOpen(false)} />
    </>
  );
}

test("the keyboard starts in the guide and Escape returns to the opener", () => {
  const view = render(<Reader />);
  const opener = view.getByRole("button", { name: "Help" });
  opener.focus();
  fireEvent.click(opener);
  const guide = view.getByRole("document", { name: "PDF shortcuts" });
  expect(document.activeElement === guide).toBe(true);
  expect(guide.tabIndex).toBe(0);
  fireEvent.keyDown(guide, { key: "Tab" });
  const close = view.getByRole("button", { name: "Close" });
  expect(document.activeElement === close).toBe(true);
  fireEvent.keyDown(close, { key: "Escape" });
  expect(view.queryByRole("dialog")).toBeNull();
  expect(document.activeElement === opener).toBe(true);
});

test("each markup tool and direction has its own named shortcut", () => {
  const view = render(<ShortcutsSheet open onClose={() => {}} />);
  const actions = view.getAllByRole("term");
  const definitions = view.getAllByRole("definition");
  function caps({ action }: { action: string }) {
    const index = actions.findIndex((term) => term.textContent === action);
    const keys = definitions[index]?.querySelectorAll("kbd");
    return Array.from(keys ?? [], (key) => key.textContent);
  }
  expect(caps({ action: "Highlight" })).toEqual(["H"]);
  expect(caps({ action: "Underline" })).toEqual(["U"]);
  expect(caps({ action: "Strikethrough" })).toEqual([IS_MAC ? "⇧" : "Shift", "U"]);
  expect(caps({ action: "Next page" })).toEqual(["J"]);
  expect(caps({ action: "Previous page" })).toEqual(["K"]);
  expect(caps({ action: "Export PDF" })).toEqual([IS_MAC ? "⌘" : "Ctrl", "S"]);
  expect(caps({ action: "Redo" })).toEqual(
    IS_MAC ? ["⇧", "⌘", "Z"] : ["Ctrl", "Shift", "Z"],
  );
});
