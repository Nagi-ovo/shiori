import "../test/setupDom";
import { describe, expect, test } from "bun:test";
import { workspaceSourceUse } from "../storage/workspaceSourceReservations";
import type { PendingPassword } from "../workspace/intake/types";
import { createPasswordRequests, type PasswordChallenge } from "./passwordRequests";

function locked(id: string): PendingPassword {
  return {
    input: {
      name: `${id}.pdf`,
      size: 4,
      bytes: new Uint8Array([37, 80, 68, 70]),
      webFileHandleId: id,
    },
    options: {},
  };
}

const inUse = (webFileHandleId: string) => workspaceSourceUse({ webFileHandleId });

function setup(retry: () => Promise<void> = async () => undefined) {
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
    const app = setup(async () => {
      app.owner.request({ ...locked("protected"), wrongPassword: true });
    });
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

  test("a later request keeps its own access when the replaced prompt is closed", async () => {
    const { owner, stop, prompt, dismissed } = setup();
    try {
      owner.request(locked("first"));
      const first = prompt();
      owner.request(locked("second"));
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
