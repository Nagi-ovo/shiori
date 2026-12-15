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
  grant?: ReturnType<typeof reserveWebFileHandles>;
};

/**
 * A PDF open can return to the picker with just a password prompt, before
 * there is a tab. Keep its file from that moment until retry hands it to a
 * tab or another prompt. Only the visible attempt can accept input.
 */
export function createPasswordRequests({
  show,
  retry,
  abandon,
}: {
  show: (challenge: PasswordChallenge | null) => void;
  retry: (input: { pending: PendingPassword; password: string }) => Promise<void>;
  abandon: (pending: PendingPassword) => void;
}) {
  let attached = false;
  let current: Attempt | null = null;
  let sequence = 0;
  const attempts = new Set<Attempt>();

  function release(attempt: Attempt) {
    if (!attempts.delete(attempt) || !attempt.grant) return;
    attempt.grant.release();
    void pruneWebFileHandles();
  }

  function cancel() {
    if (!current) return;
    const closing = current;
    current = null;
    show(null);
    release(closing);
    abandon(closing.pending);
  }

  function request(pending: PendingPassword) {
    if (!attached) return;
    const id = pending.input.webFileHandleId;
    const attempt: Attempt = { pending };
    if (id) {
      attempt.grant = reserveWebFileHandles();
      attempt.grant.hold(id);
    }
    attempts.add(attempt);
    const previous = current;
    current = attempt;
    if (previous) {
      release(previous);
      abandon(previous.pending);
    }
    show({
      id: ++sequence,
      fileName: pending.input.name,
      wrongPassword: pending.wrongPassword,
      onClose() {
        if (current === attempt) cancel();
      },
      async onSubmit(password) {
        if (current !== attempt) return;
        current = null;
        show(null);
        try {
          await retry({ pending, password });
        } finally {
          // A wrong password can already have opened another prompt.
          release(attempt);
        }
      },
    });
  }

  function attach() {
    attached = true;
    return () => {
      attached = false;
      current = null;
      for (const attempt of attempts) release(attempt);
    };
  }

  return { attach, request, cancel };
}
