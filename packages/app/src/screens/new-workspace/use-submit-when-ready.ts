import { useCallback, useEffect, useState } from "react";

/** The app draws a form anew when the theme or the size of the window changes; that takes less. */
const REDRAW_MS = 1_000;

interface HeldRequest<Request> {
  request: Request;
  /** The forms drawn now; for a moment two, when the new one is drawn before the old one goes. */
  forms: number;
  /** Runs while no form is drawn: it was closed, unless it is back before it ends. */
  leaving?: ReturnType<typeof setTimeout>;
}

/** What waits, by form. It lives outside the form, so a form that is drawn anew still has it. */
export type HeldRequests<Request> = Map<string, HeldRequest<Request>>;

/**
 * Sends a request at once when the form is ready, and otherwise holds it and sends it, once, when
 * it is. `submit` is the one of the render that sends it, so it sees what the form learned since.
 * `cancel` drops the held request; it is null while none is held. Closing the form drops it too.
 */
export function useSubmitWhenReady<Request>({
  requests,
  form,
  isReady,
  submit,
}: {
  requests: HeldRequests<Request>;
  form: string;
  isReady: boolean;
  submit: (request: Request) => Promise<void>;
}): { submit: (request: Request) => Promise<void>; cancel: (() => void) | null } {
  const [held, setHeld] = useState(() => requests.get(form) ?? null);
  useEffect(() => {
    if (!held) return;
    held.forms += 1;
    clearTimeout(held.leaving);
    return () => {
      held.forms -= 1;
      if (held.forms > 0) return;
      held.leaving = setTimeout(() => {
        if (requests.get(form) === held) requests.delete(form);
      }, REDRAW_MS);
    };
  }, [form, held, requests]);
  useEffect(() => {
    if (!held || !isReady) return;
    setHeld(null);
    // The form can be drawn twice for a moment; only one of the two sends it.
    if (requests.get(form) !== held) return;
    requests.delete(form);
    void submit(held.request);
  }, [form, held, isReady, requests, submit]);
  const submitWhenReady = useCallback(
    async (request: Request) => {
      if (isReady) {
        await submit(request);
        return;
      }
      const next = { request, forms: 0 };
      requests.set(form, next);
      setHeld(next);
    },
    [form, isReady, requests, submit],
  );
  const cancel = useCallback(() => {
    requests.delete(form);
    setHeld(null);
  }, [form, requests]);
  return { submit: submitWhenReady, cancel: held ? cancel : null };
}
