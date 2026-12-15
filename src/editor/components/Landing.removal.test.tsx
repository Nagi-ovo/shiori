import "../../test/setupDom";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import i18n from "../../i18n";
import {
  getRecent,
  recordMergedPdfRecent,
  recordRecent,
  updateRecentLastPage,
  type RecentEntry,
} from "../recentDocs";
import { Landing } from "./Landing";

const note = {
  kind: "markdown",
  name: "Minutes.md",
  size: 99,
  pages: 0,
  textDirty: true,
  cacheId: "first",
  hash: "edit",
} satisfies Omit<RecentEntry, "savedAt">;

function home(reopen: (entry: RecentEntry) => Promise<boolean> = async () => true) {
  const { container } = render(
    <Landing onOpen={() => undefined} onReopen={reopen} onOpenChangelog={() => undefined} />,
  );
  const button = (name: RegExp) => {
    const control = Array.from(container.querySelectorAll("button")).find((element) =>
      name.test(element.getAttribute("aria-label") || element.title || element.textContent.trim()),
    );
    if (!control) throw new Error(`Missing button ${name}`);
    return control;
  };
  const remove = () => {
    const trigger = button(/^Remove .*recent documents$/i);
    trigger.focus();
    fireEvent.click(trigger);
    return trigger;
  };
  return {
    button,
    remove,
    dialog: () => container.querySelector('[role="dialog"], [role="alertdialog"]'),
  };
}

describe("removing documents on Home", () => {
  beforeEach(async () => {
    localStorage.clear();
    await i18n.changeLanguage("en");
  });
  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  test("Escape keeps the edited upload and returns to its Remove button", () => {
    recordRecent(note);
    const view = home();
    const opener = view.remove();
    expect(view.dialog()?.textContent).toContain(note.name);
    expect(document.activeElement === view.button(/^Cancel$/)).toBe(true);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(view.dialog() === null).toBe(true);
    expect(document.activeElement === opener).toBe(true);
    expect(getRecent().map((row) => row.cacheId)).toEqual(["first"]);
  });

  test("Open in the warning uses the edited copy without removing it", async () => {
    recordRecent({ ...note, kind: "html", name: "Minutes.html", path: "/work/Minutes.html" });
    const opened: RecentEntry[] = [];
    const view = home(async (entry) => {
      opened.push(entry);
      return true;
    });
    view.remove();
    await act(async () => {
      fireEvent.click(view.button(/^Open document$/));
    });
    expect(opened.map((row) => row.cacheId)).toEqual(["first"]);
    expect(getRecent().map((row) => row.cacheId)).toEqual(["first"]);
  });

  test("a late page update still lets the user remove the intended merge", () => {
    const name = "Project.pdf";
    recordRecent({ name, pages: 3, cacheId: "original", size: 20 });
    recordMergedPdfRecent({ name, pages: 5, cacheId: "merged", size: 50 });
    const view = home();
    view.remove();
    expect(view.dialog()?.textContent).toContain(name);
    updateRecentLastPage("merged", 2);
    fireEvent.click(view.button(/^Remove from Recents$/i));
    expect(view.dialog() === null).toBe(true);
    expect(getRecent().map((row) => row.cacheId)).toEqual(["original"]);
    expect(document.activeElement === view.button(/^Project\.pdf$/)).toBe(true);
    view.remove();
    expect(view.dialog() === null).toBe(true);
    expect(getRecent()).toEqual([]);
    expect(document.activeElement === view.button(/^Open file$/)).toBe(true);
  });

  test("a confirmation cannot remove a newer edit to the same file", () => {
    const copy = { ...note, webFileHandleId: "file" };
    recordRecent(copy);
    const view = home();
    view.remove();
    recordRecent({ ...copy, name: "Revised.md", cacheId: "next", hash: "next-edit" });
    fireEvent.click(view.button(/^Remove from Recents$/i));
    expect(getRecent().map((row) => row.cacheId)).toEqual(["next"]);
    expect(view.dialog() === null).toBe(true);
    expect(view.button(/^Revised\.md$/).isConnected).toBe(true);
  });

  test("a failed update keeps the edited row and lets the reader retry", () => {
    recordRecent(note);
    const view = home();
    view.remove();
    const key = "shiori:recent:v1";
    const original = localStorage.getItem(key);
    if (!original) throw new Error("Missing saved row");
    localStorage.setItem(key, "not JSON");
    fireEvent.click(view.button(/^Remove from Recents$/i));
    expect(localStorage.getItem(key)).toBe("not JSON");
    expect(view.button(/^Minutes\.md$/).isConnected).toBe(true);
    localStorage.setItem(key, original);
    if (!view.dialog()) view.remove();
    fireEvent.click(view.button(/^Remove from Recents$/i));
    expect(getRecent()).toEqual([]);
  });

  test("removing a clean file is one click and focuses the next file", () => {
    recordRecent({ ...note, cacheId: "older", name: "Other.md" });
    recordRecent({ ...note, textDirty: false });
    const view = home();
    view.remove();
    expect(view.dialog() === null).toBe(true);
    expect(getRecent().map((row) => row.cacheId)).toEqual(["older"]);
    expect(document.activeElement === view.button(/^Other\.md$/)).toBe(true);
  });

  test("the recent list cannot discard a file while Continue opens it", async () => {
    recordRecent({ ...note, textDirty: false });
    const opening = Promise.withResolvers<boolean>();
    const view = home(() => opening.promise);
    fireEvent.click(view.button(/^Continue last session$/));
    view.remove();
    const stillThere = getRecent().map((row) => row.cacheId);
    await act(async () => {
      opening.resolve(true);
      await opening.promise;
    });
    expect(stillThere).toEqual(["first"]);
  });
});
