import { useCallback, useEffect, useState } from "react";

/**
 * Sends a request at once when the form is ready, and otherwise holds it and sends it, once, when
 * it is. `submit` is the one of the render that sends it, so it sees what the form learned since.
 * `cancel` drops the held request; it is null while none is held.
 */
export function useSubmitWhenReady<Request>(
  isReady: boolean,
  submit: (request: Request) => Promise<void>,
): { submit: (request: Request) => Promise<void>; cancel: (() => void) | null } {
  const [held, setHeld] = useState<{ request: Request } | null>(null);
  useEffect(() => {
    if (!held || !isReady) return;
    setHeld(null);
    void submit(held.request);
  }, [held, isReady, submit]);
  const submitWhenReady = useCallback(
    async (request: Request) => {
      if (isReady) await submit(request);
      else setHeld({ request });
    },
    [isReady, submit],
  );
  const cancel = useCallback(() => setHeld(null), []);
  return { submit: submitWhenReady, cancel: held ? cancel : null };
}
