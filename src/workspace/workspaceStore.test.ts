import { describe, expect, test } from "bun:test";
import { createWorkspaceStore } from "./workspaceStore";

const workspace = () =>
  createWorkspaceStore({ tabs: [], activeTabId: null, folderPaths: [] });

describe("navigation claims", () => {
  test("each document of a multi-select batch comes forward in turn", () => {
    const store = workspace();
    const batch = store.getState().claimForegroundIntent();

    const first = store.getState().claimOpen(batch);
    expect(first.ownsForeground()).toBe(true);
    const second = store.getState().claimOpen(batch);

    expect(first.ownsForeground()).toBe(false);
    expect(second.ownsForeground()).toBe(true);
  });

  test("a tab click ends the batch's right to the screen", () => {
    const store = workspace();
    const batch = store.getState().claimForegroundIntent();
    store.getState().claimOpen(batch);

    const clicked = store.getState().claimNavigation();
    const late = store.getState().claimOpen(batch);

    expect(late.ownsForeground()).toBe(false);
    expect(clicked.ownsForeground()).toBe(true);
  });

  test("slow reads and password retries cannot cancel the next selection", () => {
    const store = workspace();
    const first = store.getState().claimForegroundIntent();
    const next = store.getState().claimForegroundIntent();
    const report = store.getState().claimOpen(next);
    const oldFile = store.getState().claimOpen(first);
    const retry = store.getState().claimOpen(oldFile.retryIntent);

    expect(oldFile.ownsForeground()).toBe(false);
    expect(retry.ownsForeground()).toBe(false);
    expect(report.ownsForeground()).toBe(true);

    const choice = store.getState().claimNavigation();
    expect(oldFile.ownsForeground()).toBe(false);
    expect(report.ownsForeground()).toBe(false);
    expect(choice.ownsForeground()).toBe(true);
  });
});
