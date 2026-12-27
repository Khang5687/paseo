import { useCallback, useMemo, useState } from "react";
import { isWeb } from "@/constants/platform";
import { SendTapGuard } from "./send-tap-guard";

export interface SendTapHandlers {
  /** The Send button sent on a press. */
  sent: () => void;
  /** The Send button sent on a long press, with the finger still down. */
  sentByLongPress: () => void;
  /** What covered the message box went away under his finger. */
  coverLeft: () => void;
  allowsSend: () => boolean;
  /** `press`, for Send and the buttons that take its place: a press of the same tap does nothing. */
  guardPress: <Press extends unknown[]>(
    press: (...event: Press) => void,
  ) => (...event: Press) => void;
}

/** One guard per composer; see `SendTapGuard`. */
export function useSendTapGuard(): SendTapHandlers {
  const [guard] = useState(() => new SendTapGuard());

  const sent = useCallback(() => guard.sent(), [guard]);

  const sentByLongPress = useCallback(() => {
    if (!isWeb) {
      // A native press belongs to the view it began on, so its release reaches nothing else.
      guard.sent();
      return;
    }
    guard.sentWhileHeld();
    const release = () => {
      window.removeEventListener("pointerup", release, true);
      window.removeEventListener("pointercancel", release, true);
      guard.released();
    };
    window.addEventListener("pointerup", release, true);
    window.addEventListener("pointercancel", release, true);
  }, [guard]);

  const coverLeft = useCallback(() => guard.coverLeft(), [guard]);
  const allowsSend = useCallback(() => guard.allowsSend(), [guard]);

  const guardPress = useCallback(
    <Press extends unknown[]>(press: (...event: Press) => void) =>
      (...event: Press) => {
        if (guard.allowsPress()) press(...event);
      },
    [guard],
  );

  return useMemo(
    () => ({ sent, sentByLongPress, coverLeft, allowsSend, guardPress }),
    [allowsSend, coverLeft, guardPress, sent, sentByLongPress],
  );
}
