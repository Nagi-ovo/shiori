import { describe, expect, test } from "bun:test";
import { DraftConflict } from "../editor/hooks/draftRecovery";
import { DraftSaveError } from "../storage/drafts";
import { createDraftConflictChoice } from "./draftConflictChoice";

const newerDraft = () => new DraftSaveError("conflict", "newer draft in another window");

function blockedLeave() {
  const calls: string[] = [];
  const error = new DraftConflict({
    cause: newerDraft(),
    discard: () => calls.push("discard"),
  });
  const route = { error, leave: () => calls.push("leave") };
  return { calls, route };
}

describe("draft conflict choice", () => {
  test("a leave refused for another window's newer draft asks the reader", () => {
    const choice = createDraftConflictChoice();
    const { calls, route } = blockedLeave();
    expect(choice.handleBlockedLeave(route)).toBe(true);
    expect(choice.current()).not.toBeNull();
    expect(calls).toEqual([]);
  });

  test("a reported error alone cannot authorize discarding a PDF", () => {
    const choice = createDraftConflictChoice();
    const { route } = blockedLeave();
    for (const error of [
      new DraftSaveError("quota", "full"),
      new DraftSaveError("transient", "busy"),
      newerDraft(),
    ]) {
      expect(choice.handleBlockedLeave({ ...route, error })).toBe(true);
      expect(choice.current()).toBeNull();
    }
    for (const error of [new Error("text write failed"), null, { kind: "conflict" }]) {
      expect(choice.handleBlockedLeave({ ...route, error })).toBe(false);
    }
    expect(choice.current()).toBeNull();
  });

  test("discarding drops the refused copy and continues the leave just once", () => {
    const choice = createDraftConflictChoice();
    const { calls, route } = blockedLeave();
    choice.handleBlockedLeave(route);
    const offer = choice.current();
    offer?.discard();
    offer?.discard();
    choice.handleBlockedLeave(route);
    expect(calls).toEqual(["discard", "leave"]);
    expect(choice.current()).toBeNull();
  });

  test("recovery withdraws the choice and rejects late requests for the old copy", () => {
    const choice = createDraftConflictChoice();
    const { calls, route } = blockedLeave();
    choice.handleBlockedLeave(route);
    const offer = choice.current();
    route.error.revoke();
    expect(choice.current()).toBeNull();
    choice.handleBlockedLeave(route);
    expect(choice.current()).toBeNull();
    offer?.discard();
    offer?.exportCopy(() => calls.push("export"));
    expect(calls).toEqual([]);
  });

  test("exporting opens the export and leaves nothing behind it", () => {
    const choice = createDraftConflictChoice();
    const { calls, route } = blockedLeave();
    choice.handleBlockedLeave(route);
    const offer = choice.current();
    offer?.exportCopy(() => calls.push("export"));
    expect(choice.current()).toBeNull();
    offer?.discard();
    expect(calls).toEqual(["export"]);
  });

  test("dismissing keeps the document open and its copy untouched", () => {
    const choice = createDraftConflictChoice();
    const { calls, route } = blockedLeave();
    choice.handleBlockedLeave(route);
    const offer = choice.current();
    offer?.dismiss();
    offer?.discard();
    expect(choice.current()).toBeNull();
    expect(calls).toEqual([]);
  });

  test("closing the window and then quitting asks for the latest leave only", () => {
    const choice = createDraftConflictChoice();
    const { calls, route } = blockedLeave();
    choice.handleBlockedLeave(route);
    const close = choice.current();
    choice.handleBlockedLeave({ ...route, leave: () => calls.push("quit") });
    close?.discard();
    expect(calls).toEqual([]);
    choice.current()?.discard();
    expect(calls).toEqual(["discard", "quit"]);
  });

  test("an older decision cannot affect a newer conflict", () => {
    const choice = createDraftConflictChoice();
    const first = blockedLeave();
    const second = blockedLeave();
    choice.handleBlockedLeave(first.route);
    const prior = choice.current();
    choice.handleBlockedLeave(second.route);
    first.route.error.revoke();
    choice.handleBlockedLeave(first.route);
    prior?.dismiss();
    prior?.exportCopy(() => first.calls.push("export"));
    prior?.discard();
    choice.current()?.discard();
    expect(first.calls).toEqual([]);
    expect(second.calls).toEqual(["discard", "leave"]);
  });

  test("notifies subscribers when the choice opens and closes", () => {
    const choice = createDraftConflictChoice();
    const seen: boolean[] = [];
    const unsubscribe = choice.subscribe(() => seen.push(Boolean(choice.current())));
    const { route } = blockedLeave();
    choice.handleBlockedLeave(route);
    route.error.revoke();
    unsubscribe();
    choice.handleBlockedLeave(blockedLeave().route);
    expect(seen).toEqual([true, false]);
  });
});
