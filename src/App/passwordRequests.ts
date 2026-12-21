import { pruneWebFileHandles } from "../storage/recentFileHandles";
import { reserveWebFileHandles } from "../storage/workspaceSourceReservations";
import type { PendingPassword } from "../workspace/intake/types";

export type PasswordChallenge = {
  id: number;
  fileName: string;
  wrongPassword?: boolean;
  onSubmit: (password: string) => Promise<void>;
  onClose: () => void;
};

type Attempt = {
  pending: PendingPassword;
  grant: ReturnType<typeof reserveWebFileHandles> | undefined;
};

type Phase =
  | { kind: "detached" }
  | { kind: "idle" }
  | { kind: "asking"; attempt: Attempt }
  | { kind: "opening"; attempt: Attempt };

/**
 * A PDF open can return to the picker with just a password prompt, before
 * there is a tab. Protect every file on arrival and prompt in selection
 * order. Only the visible dialog can answer or dismiss its own request.
 */
export function createPasswordRequests({
  show,
  retry,
  abandon,
}: {
  show: (challenge: PasswordChallenge | null) => void;
  retry: (input: { pending: PendingPassword; password: string }) => Promise<PendingPassword | void>;
  abandon: (pending: PendingPassword) => void;
}) {
  const waiting: Attempt[] = [];
  let phase: Phase = { kind: "detached" };
  let sequence = 0;

  function release(attempt: Attempt) {
    if (!attempt.grant) return;
    attempt.grant.release();
    attempt.grant = undefined;
    void pruneWebFileHandles();
  }

  function discard(attempt: Attempt) {
    release(attempt);
    abandon(attempt.pending);
  }

  function advance() {
    const next = waiting.shift();
    if (next) return ask(next);
    phase = { kind: "idle" };
    show(null);
  }

  function ask(attempt: Attempt) {
    const { pending } = attempt;
    const visible = { kind: "asking", attempt } satisfies Phase;
    phase = visible;
    show({
      id: ++sequence,
      fileName: pending.input.name,
      wrongPassword: pending.wrongPassword,
      onClose() {
        if (phase !== visible) return;
        discard(attempt);
        advance();
      },
      async onSubmit(password) {
        if (phase !== visible) return;
        const opening = { kind: "opening", attempt } satisfies Phase;
        phase = opening;
        show(null);
        let again: PendingPassword | void = undefined;
        try {
          again = await retry({ pending, password });
        } finally {
          if (again && phase === opening) {
            ask({ ...attempt, pending: again });
          } else {
            release(attempt);
            // Navigation while the file was loading withdrew this prompt.
            if (again) abandon(again);
            if (phase === opening) advance();
          }
        }
      },
    });
  }

  function request(pending: PendingPassword) {
    if (phase.kind === "detached") return;
    const id = pending.input.webFileHandleId;
    const grant = id ? reserveWebFileHandles() : undefined;
    if (id) grant?.hold(id);
    const attempt = { pending, grant };
    if (phase.kind === "idle") ask(attempt);
    else waiting.push(attempt);
  }

  function clear(next: "idle" | "detached") {
    if (phase.kind === "detached") return;
    const previous = phase;
    phase = { kind: next };
    if (previous.kind === "asking") {
      if (next === "idle") show(null);
      discard(previous.attempt);
    } else if (previous.kind === "opening" && next === "detached") {
      release(previous.attempt);
    }
    for (const attempt of waiting.splice(0)) discard(attempt);
  }

  return {
    attach() {
      phase = { kind: "idle" };
      return () => clear("detached");
    },
    request,
    cancel: () => clear("idle"),
  };
}
