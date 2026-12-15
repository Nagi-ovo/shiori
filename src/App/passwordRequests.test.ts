import "../test/setupDom";
import { describe, expect, test } from "bun:test";
import { workspaceSourceUse } from "../storage/workspaceSourceReservations";
import { deferred } from "../workspace/intake/testing";
import type { PendingPassword } from "../workspace/intake/types";
import { createPasswordRequests, type PasswordChallenge } from "./passwordRequests";

function locked(id: string): PendingPassword {
  return {
    input: {
      kind: "snapshot",
      name: `${id}.pdf`,
      size: 4,
      bytes: new Uint8Array([37, 80, 68, 70]),
      webFileHandleId: id,
    },
    options: {},
  };
}

const inUse = (webFileHandleId: string) => workspaceSourceUse({ webFileHandleId });

type Retry = Parameters<typeof createPasswordRequests>[0]["retry"];

function setup(retry: Retry = async () => undefined) {
  let current: PasswordChallenge | null = null;
  const dismissed: string[] = [];
  const owner = createPasswordRequests({
    show: (prompt) => { current = prompt; },
    abandon: (pending) => { dismissed.push(pending.input.name); },
    retry,
  });
  const stop = owner.attach();
  return {
    owner,
    stop,
    dismissed,
    visible: () => current,
    prompt: () => {
      if (!current) throw new Error("Expected an open password prompt");
      return current;
    },
  };
}

describe("a PDF waiting for a password", () => {
  test("protects the original before showing the dialog and releases it on dismissal", () => {
    const { owner, stop, dismissed, prompt, visible } = setup();
    try {
      owner.request(locked("brief"));
      expect(inUse("brief")).toBe("here");
      const first = prompt();
      expect(first.fileName).toBe("brief.pdf");
      first.onClose();
      first.onClose();
      expect(inUse("brief")).toBe("unused");
      expect(visible()).toBeNull();
      expect(dismissed).toEqual(["brief.pdf"]);
    } finally {
      stop();
    }
  });

  test("closing or submitting the same dialog twice cannot interrupt the retry", async () => {
    let finish = () => {};
    const wait = new Promise<void>((resolve) => { finish = resolve; });
    let retries = 0;
    const { owner, stop, prompt, visible } = setup(async () => {
      retries++;
      await wait;
    });
    try {
      owner.request(locked("book"));
      const first = prompt();
      const opening = first.onSubmit("test");
      expect(visible()).toBeNull();
      first.onClose();
      const duplicate = first.onSubmit("test");
      expect(inUse("book")).toBe("here");
      finish();
      await Promise.all([opening, duplicate]);
      expect(retries).toBe(1);
      expect(inUse("book")).toBe("unused");
    } finally {
      finish();
      stop();
    }
  });

  test("the first attempt cannot release a new request for the same file", async () => {
    const app = setup(async ({ pending }) => ({ ...pending, wrongPassword: true }));
    try {
      app.owner.request(locked("protected"));
      const first = app.prompt();
      await first.onSubmit("incorrect");
      first.onClose();
      expect(app.prompt().wrongPassword).toBe(true);
      expect(inUse("protected")).toBe("here");
      app.owner.cancel();
      expect(inUse("protected")).toBe("unused");
      expect(app.dismissed).toEqual(["protected.pdf"]);
    } finally {
      app.stop();
    }
  });

  test("skipping one document keeps the following prompt and its original", async () => {
    const { owner, stop, prompt, dismissed } = setup();
    try {
      owner.request(locked("first"));
      const first = prompt();
      owner.request(locked("second"));
      expect(prompt().fileName).toBe("first.pdf");
      expect(inUse("first")).toBe("here");
      expect(inUse("second")).toBe("here");
      first.onClose();
      await first.onSubmit("old");
      expect(inUse("first")).toBe("unused");
      expect(inUse("second")).toBe("here");
      expect(prompt().fileName).toBe("second.pdf");
      expect(dismissed).toEqual(["first.pdf"]);
    } finally {
      stop();
    }
    expect(inUse("second")).toBe("unused");
  });

  test("two files of the same name get independent passwords, even after a wrong answer", async () => {
    const answered: [string | undefined, string][] = [];
    const app = setup(async ({ pending, password }) => {
      answered.push([pending.input.webFileHandleId, password]);
      if (password === "incorrect") return { ...pending, wrongPassword: true };
    });
    try {
      app.owner.request(locked("report"));
      const first = app.prompt();
      const other = locked("copy");
      other.input.name = "report.pdf";
      app.owner.request(other);
      await first.onSubmit("incorrect");
      const next = app.prompt();
      expect(next.wrongPassword).toBe(true);
      expect(next.id).not.toBe(first.id);
      first.onClose();
      await first.onSubmit("stale");
      expect(inUse("report")).toBe("here");
      expect(inUse("copy")).toBe("here");
      await next.onSubmit("one");
      expect(inUse("report")).toBe("unused");
      expect(inUse("copy")).toBe("here");
      expect(app.prompt().wrongPassword).toBeFalsy();
      await app.prompt().onSubmit("two");
      expect(answered).toEqual([["report", "incorrect"], ["report", "one"], ["copy", "two"]]);
      expect(app.dismissed).toEqual([]);
      expect(app.visible()).toBeNull();
      expect(inUse("copy")).toBe("unused");
    } finally {
      app.stop();
    }
  });

  test("a slow attempt holds its place ahead of files chosen during the retry", async () => {
    const gate = deferred<void>();
    const app = setup(async () => gate.promise);
    try {
      app.owner.request(locked("first"));
      app.owner.request(locked("second"));
      const submitted = app.prompt().onSubmit("one");
      app.owner.request(locked("third"));
      expect(app.visible()).toBeNull();
      expect(inUse("first")).toBe("here");
      gate.resolve();
      await submitted;
      expect(app.prompt().fileName).toBe("second.pdf");
      app.prompt().onClose();
      expect(app.prompt().fileName).toBe("third.pdf");
      expect(app.dismissed).toEqual(["second.pdf"]);
    } finally {
      gate.resolve();
      app.stop();
    }
  });

  test("leaving during a retry cancels the rest and ignores its late wrong answer", async () => {
    const gate = deferred<void>();
    const app = setup(async ({ pending }) => {
      await gate.promise;
      return { ...pending, wrongPassword: true };
    });
    try {
      app.owner.request(locked("in-flight"));
      const submitted = app.prompt().onSubmit("wrong");
      app.owner.request(locked("held"));
      app.owner.cancel();
      expect(inUse("held")).toBe("unused");
      expect(inUse("in-flight")).toBe("here");
      app.owner.request(locked("new"));
      gate.resolve();
      await submitted;
      expect(inUse("in-flight")).toBe("unused");
      expect(app.dismissed.sort()).toEqual(["held.pdf", "in-flight.pdf"]);
      expect(app.prompt().fileName).toBe("new.pdf");
      expect(inUse("new")).toBe("here");
    } finally {
      gate.resolve();
      app.stop();
    }
  });

  test("a deliberate switch abandons all unanswered prompts once", async () => {
    const app = setup();
    try {
      app.owner.request(locked("one"));
      const first = app.prompt();
      app.owner.request(locked("two"));
      app.owner.request(locked("three"));
      expect(app.dismissed).toEqual([]);
      app.owner.cancel();
      app.owner.cancel();
      first.onClose();
      await first.onSubmit("stale");
      expect(app.visible()).toBeNull();
      expect(app.dismissed.sort()).toEqual(["one.pdf", "three.pdf", "two.pdf"]);
      for (const id of ["one", "two", "three"]) expect(inUse(id)).toBe("unused");
    } finally {
      app.stop();
    }
  });

  test("a failed retry releases the file without clearing a newer prompt", async () => {
    const app = setup(async () => {
      app.owner.request(locked("next"));
      throw new Error("Load failed");
    });
    try {
      app.owner.request(locked("prior"));
      await expect(app.prompt().onSubmit("test")).rejects.toThrow("Load failed");
      expect(inUse("prior")).toBe("unused");
      expect(inUse("next")).toBe("here");
      expect(app.prompt().fileName).toBe("next.pdf");
    } finally {
      app.stop();
    }
  });

  test("unmount releases a retry and ignores a late password request", async () => {
    let finish = () => {};
    const wait = new Promise<void>((resolve) => { finish = resolve; });
    const app = setup(async () => {
      await wait;
      app.owner.request(locked("late"));
    });
    app.owner.request(locked("closing"));
    const opening = app.prompt().onSubmit("test");
    app.stop();
    expect(inUse("closing")).toBe("unused");
    finish();
    await opening;
    expect(app.visible()).toBeNull();
    expect(inUse("late")).toBe("unused");
    const detach = app.owner.attach();
    try {
      app.owner.request(locked("again"));
      expect(inUse("again")).toBe("here");
    } finally {
      detach();
    }
    expect(inUse("again")).toBe("unused");
  });
});
