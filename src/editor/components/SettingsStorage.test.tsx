import "../../test/setupDom";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { HASH, page } from "../../test/twoWindowDraft";
import { draftIdFor } from "../../storage/draftIdentity";
import { protectOpenDrafts } from "../../storage/draftProtection";
import i18n from "../../i18n";

const { StorageControls } = await import("./SettingsStorage");
const { drafts, __draftsTest } = await import("../../storage/drafts");

beforeAll(async () => {
  await i18n.changeLanguage("en");
});

beforeEach(async () => {
  await __draftsTest.reset();
});

afterEach(async () => {
  cleanup();
  await __draftsTest.reset();
});

function save({ id, fileName = "paper.pdf" }: { id: string; fileName?: string }) {
  return drafts.put({
    id,
    fileName,
    fileSize: 4,
    pdfBytes: new Uint8Array([1, 2, 3, 4]),
    model: { pages: [page], overlays: [] },
    lastTouched: 1,
  });
}

describe("Settings storage rows", () => {
  test("each delete button names the draft it deletes", async () => {
    await save({ id: HASH, fileName: "thesis.pdf" });
    await save({ id: "c".repeat(64), fileName: "receipt.pdf" });
    const view = render(<StorageControls />);
    expect(await view.findByRole("button", { name: "Delete thesis.pdf" })).toBeTruthy();
    expect(view.getByRole("button", { name: "Delete receipt.pdf" })).toBeTruthy();
  });

  test("the same PDF at two paths can be reviewed and removed independently", async () => {
    const original = draftIdFor(HASH, { type: "path", path: "/docs/paper.pdf" });
    const copy = draftIdFor(HASH, { type: "path", path: "/backup/paper.pdf" });
    await save({ id: original });
    await save({ id: copy });
    const view = render(<StorageControls />);
    expect(await view.findByText("/docs/paper.pdf")).toBeTruthy();
    expect(view.getByText("/backup/paper.pdf")).toBeTruthy();
    const opener = view.getByRole("button", { name: "Delete /docs/paper.pdf" });
    expect(view.getByRole("button", { name: "Delete /backup/paper.pdf" })).toBeTruthy();
    opener.focus();
    fireEvent.click(opener);
    const confirm = within(view.getByRole("dialog"));
    expect(confirm.getByText("/docs/paper.pdf")).toBeTruthy();
    expect(confirm.queryByText("/backup/paper.pdf")).toBeNull();
    expect(document.activeElement === confirm.getByRole("button", { name: "Cancel" })).toBe(true);
    expect(await drafts.get(original)).toBeDefined();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(view.queryByRole("dialog") === null).toBe(true);
    expect(document.activeElement === opener).toBe(true);
    expect(await drafts.get(original)).toBeDefined();

    fireEvent.click(opener);
    fireEvent.click(within(view.getByRole("dialog")).getByRole("button", { name: "Delete draft" }));
    await waitFor(() => {
      expect(view.queryByRole("dialog") === null).toBe(true);
      expect(view.queryByText("/docs/paper.pdf") === null).toBe(true);
    });
    expect(await drafts.get(original)).toBeUndefined();
    expect(await drafts.get(copy)).toBeDefined();
    expect(view.container.contains(document.activeElement)).toBe(true);
  });

  test("an open report is excluded from the bulk decision", async () => {
    const stop = protectOpenDrafts(() => [HASH]);
    try {
      await save({ id: HASH, fileName: "report.pdf" });
      await save({ id: "b".repeat(64), fileName: "story.pdf" });
      const view = render(<StorageControls />);
      const row = await view.findByRole("button", { name: "Delete report.pdf" });
      expect(row.matches(":disabled, [aria-disabled=true]")).toBe(true);
      fireEvent.click(view.getByRole("button", { name: "Delete closed drafts" }));
      const confirm = within(view.getByRole("dialog"));
      expect(confirm.getByText("story.pdf")).toBeTruthy();
      expect(confirm.queryByText("report.pdf")).toBeNull();
      fireEvent.click(confirm.getByRole("button", { name: "Delete draft" }));
      await waitFor(() => {
        expect(view.queryByRole("dialog") === null).toBe(true);
        expect(view.queryByText("story.pdf") === null).toBe(true);
      });
      expect((await drafts.list()).map(item => item.fileName)).toEqual(["report.pdf"]);
    } finally {
      act(stop);
    }
  });
});

test("same-named browser handles keep their distinct labels through confirmation", async () => {
  for (const id of ["left", "right"]) {
    await save({ id: draftIdFor(HASH, { type: "webFileHandle", id }) });
  }
  const view = render(<StorageControls />);
  const remove = await view.findByRole("button", { name: /Delete paper\.pdf.*Browser file 2/ });
  fireEvent.click(remove);
  const review = within(view.getByRole("dialog"));
  expect(review.getByText("Browser file 2")).toBeTruthy();
  expect(review.queryByText("Browser file 1")).toBeNull();
  fireEvent.click(review.getByRole("button", { name: "Cancel" }));
  expect(await drafts.list()).toHaveLength(2);
});
