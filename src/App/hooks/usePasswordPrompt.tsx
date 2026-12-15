import { useLayoutEffect, useState } from "react";
import { PasswordDialog } from "../../editor/components/PasswordDialog";
import i18n from "../../i18n";
import {
  settleSupersededLoad,
  type ColdLoadPorts,
} from "../../workspace/intake/coldLoad";
import { openPdf } from "../../workspace/intake/openPdf";
import { showPlatformOpenError } from "../openErrors";
import { createPasswordRequests, type PasswordChallenge } from "../passwordRequests";
import { makePasswordPromptRetryable } from "../tabLifecyclePorts";

/** Keep the request alive when the screen behind the dialog changes. */
export function usePasswordPrompt(intake: ColdLoadPorts) {
  const [challenge, show] = useState<PasswordChallenge | null>(null);
  const [owner] = useState(() => createPasswordRequests({
    show,
    abandon: makePasswordPromptRetryable,
    retry: async ({ pending, password }) => {
      const { input, options } = pending;
      try {
        await openPdf({ ...input, password }, options, intake);
      } catch (error) {
        showPlatformOpenError(error, input.name, i18n.t, input.path);
      } finally {
        // A superseded load must not force a second prompt on the next visit.
        settleSupersededLoad(options.tabId, intake);
      }
    },
  }));
  useLayoutEffect(() => owner.attach(), [owner]);

  return {
    requestPassword: owner.request,
    cancelPassword: owner.cancel,
    passwordDialog: challenge && (
      <PasswordDialog
        key={challenge.id}
        fileName={challenge.fileName}
        wrongPassword={challenge.wrongPassword}
        onSubmit={challenge.onSubmit}
        onClose={challenge.onClose}
      />
    ),
  };
}
