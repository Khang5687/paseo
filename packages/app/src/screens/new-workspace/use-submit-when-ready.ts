import { useCallback, useEffect, useState } from "react";

/**
 * Sends a request at once when the form is ready, and otherwise holds it and sends it, once, when
 * it is. `submit` is the one of the render that sends it, so it sees what the form learned since.
 */
export function useSubmitWhenReady<Request>(
  isReady: boolean,
  submit: (request: Request) => Promise<void>,
): (request: Request) => Promise<void> {
  const [held, setHeld] = useState<{ request: Request } | null>(null);
  useEffect(() => {
    if (!held || !isReady) return;
    setHeld(null);
    void submit(held.request);
  }, [held, isReady, submit]);
  return useCallback(
    async (request) => {
      if (isReady) await submit(request);
      else setHeld({ request });
    },
    [isReady, submit],
  );
}
