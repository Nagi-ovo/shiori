// Tiny external-state toast bus. Kept dep-free and hook-less so any
// non-component code (store actions, utility functions) can pop a
// transient message without plumbing props.
//
// Components subscribe via <ToastHost /> — see editor/components/ToastHost.tsx.
import type { DraftFailure } from "./hooks/draftSyncState";

export type ToastTone = "info" | "hint" | "error";

export type ToastAction = { label: string; onClick: () => void };

// Locale-agnostic payloads for messages produced by non-React code. The
// helper stays free of i18n imports; <ToastHost /> resolves each `kind`
// to localised copy via t() at render time, so the active language always
// wins and no English sentinel strings live in toast state.
export type ToastL10nMessage =
  | { kind: "savedTo"; path: string }
  | { kind: "savedAs"; path: string }
  | { kind: "sharedAs"; path: string }
  | { kind: "closedDraft"; name: string }
  | { kind: "draftFailure"; reason: DraftFailure["kind"] }
  | { kind: "liveAnnotations"; added: number };

export type ToastMessage = string | ToastL10nMessage;

export type ToastItem = {
  id: number;
  message: ToastMessage;
  detail?: string;
  tone: ToastTone;
  action?: ToastAction;
  actions?: ToastAction[];
};

type Listener = (items: ToastItem[]) => void;

let nextId = 1;
type QueuedToast = ToastItem & { onDismiss?: () => void };
let items: QueuedToast[] = [];
const listeners = new Set<Listener>();
const timers = new Map<number, number>();
const MAX_VISIBLE_TOASTS = 4;
const ERROR_TIMEOUT_MS = 5200;

function emit() {
  for (const fn of listeners) fn(items);
}

function release({ id, onDismiss }: QueuedToast) {
  const timer = timers.get(id);
  if (timer !== undefined) window.clearTimeout(timer);
  timers.delete(id);
  onDismiss?.();
}

function dismiss(id: number) {
  const item = items.find((i) => i.id === id);
  if (!item) return;
  items = items.filter((i) => i.id !== id);
  release(item);
  emit();
}

function scheduleDismiss(id: number, timeoutMs: number): void {
  const previous = timers.get(id);
  if (previous !== undefined) window.clearTimeout(previous);
  timers.set(
    id,
    window.setTimeout(() => dismiss(id), timeoutMs),
  );
}

function samePassiveToast(
  current: ToastItem,
  incoming: Omit<ToastItem, "id">,
): boolean {
  if (current.action || current.actions || incoming.action || incoming.actions) {
    return false;
  }
  return (
    current.tone === incoming.tone &&
    current.detail === incoming.detail &&
    JSON.stringify(current.message) === JSON.stringify(incoming.message)
  );
}

function push(item: Omit<QueuedToast, "id">, timeoutMs = 3400): number {
  const duplicate = items.find((current) => samePassiveToast(current, item));
  if (duplicate) {
    // Move the existing card to the newest edge and extend its lifetime. This
    // keeps a batch of identical unsupported-file errors from covering the UI
    // without discarding distinct failures the user still needs to see.
    items = [...items.filter((current) => current.id !== duplicate.id), duplicate];
    scheduleDismiss(duplicate.id, timeoutMs);
    emit();
    return duplicate.id;
  }
  return append({ item, timeoutMs });
}

function append({ item, timeoutMs }: {
  item: Omit<QueuedToast, "id">;
  timeoutMs: number;
}): number {
  const id = nextId++;
  items = [...items, { ...item, id }];
  while (items.length > MAX_VISIBLE_TOASTS) {
    const oldest = items.shift();
    if (!oldest) break;
    release(oldest);
  }
  scheduleDismiss(id, timeoutMs);
  emit();
  return id;
}

export function subscribe(fn: Listener): () => void {
  listeners.add(fn);
  fn(items);
  return () => {
    listeners.delete(fn);
  };
}

export const toast = {
  show(message: ToastMessage, detail?: string) {
    push({ message, detail, tone: "info" });
  },
  // Guidance is neither a confirmation nor an interrupting error. Its
  // owner can withdraw it as soon as the reader completes the action.
  hint(message: string) {
    const id = push({ message, tone: "hint" });
    return () => dismiss(id);
  },
  // The owner can withdraw an action early. Expiry, eviction and manual
  // dismissal release the same resources as an explicit withdrawal.
  showAction({ message, action, onDismiss }: {
    message: string;
    action: ToastAction;
    onDismiss: () => void;
  }) {
    const id = push({ message, tone: "info", action, onDismiss });
    return () => dismiss(id);
  },
  showActions(message: string, actions: ToastAction[], detail?: string) {
    const id = push({ message, detail, tone: "info", actions }, 8000);
    return () => dismiss(id);
  },
  error(message: string, detail?: string) {
    push({ message, detail, tone: "error" }, ERROR_TIMEOUT_MS);
  },
  // Each editor owns one warning. A retry can change the reason in place,
  // preserving focus and order. Dismissal or expiry ends just that notice.
  createDraftWarning() {
    let id: number | undefined;
    return (failure: DraftFailure | null) => {
      const current = items.find((item) => item.id === id);
      if (!failure) {
        if (current) dismiss(current.id);
        return;
      }
      const item: Omit<ToastItem, "id"> = {
        tone: "error",
        message: { kind: "draftFailure", reason: failure.kind },
      };
      if (!current) {
        id = append({ item, timeoutMs: ERROR_TIMEOUT_MS });
        return;
      }
      scheduleDismiss(current.id, ERROR_TIMEOUT_MS);
      if (samePassiveToast(current, item)) return;
      items = items.map((entry) => entry === current ? { ...current, ...item } : entry);
      emit();
    };
  },
  errorAction(message: string, action: ToastAction, detail?: string) {
    push({ message, detail, tone: "error", action }, 8000);
  },
  // A Live API client just mutated the open document; the user performed no
  // action, so the change (and the redo stack it cleared) must be announced.
  showLiveAnnotations(added: number) {
    push({ message: { kind: "liveAnnotations", added }, tone: "info" });
  },
  showSaved(
    platform: "desktop" | "web" | "mobile",
    path: string,
    actions?: ToastAction[],
  ) {
    if (platform === "desktop") {
      push(
        { message: { kind: "savedTo", path }, tone: "info", actions },
        actions ? 8000 : 3400,
      );
    } else {
      if (platform === "mobile") {
        push({ message: { kind: "sharedAs", path }, tone: "info" });
        return;
      }
      // The "check your Downloads folder" detail is attached by ToastHost,
      // which owns localisation for structured messages.
      push({ message: { kind: "savedAs", path }, tone: "info" });
    }
  },
  dismissByKind({ kind }: Pick<ToastL10nMessage, "kind">) {
    for (const { message, id } of items) {
      if (typeof message !== "string" && message.kind === kind) dismiss(id);
    }
  },
  dismiss,
};

const TRAILING_ASCII_STOP = /[.!?:…][)"'”’\]]*$/u;
const TRAILING_CJK_STOP = /[。！？：…][）”’」』】]*$/u;

// Join a toast title and detail for live regions without duplicating a trailing
// stop, using each language's natural sentence separator when none is present.
export function formatToastAnnouncement({
  message,
  detail,
  language,
}: {
  message: string;
  detail?: string;
  language: string;
}): string {
  const head = message.trim();
  const tail = detail?.trim() ?? "";
  if (!head) return tail;
  if (!tail) return head;
  if (TRAILING_CJK_STOP.test(head)) return `${head}${tail}`;
  if (TRAILING_ASCII_STOP.test(head)) return `${head} ${tail}`;
  const isCjk = language.startsWith("ja") || language.startsWith("zh");
  return isCjk ? `${head}。${tail}` : `${head}. ${tail}`;
}
