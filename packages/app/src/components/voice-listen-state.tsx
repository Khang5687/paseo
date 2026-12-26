import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { VoiceListenView } from "@/voice/voice-runtime";

/** Whole seconds left in a reply window, ticking down; null when there is no countdown. */
function useSecondsLeft(endsAt: number | null): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (endsAt === null) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [endsAt]);
  if (endsAt === null) return null;
  return Math.max(0, Math.ceil((endsAt - now) / 1000));
}

export interface VoiceListenLabels {
  /** Fits the panel's meter slot: "Asleep", "8 s", "Tap to wake". */
  short: string;
  /** For the black screen and screen readers. */
  long: string;
  /** The mic is closed; a tap opens it. */
  asleep: boolean;
}

/**
 * Words for the mic flow, or null when there is nothing to say: always listening, an older host,
 * or the mic simply listening.
 */
export function useVoiceListenLabels(view: VoiceListenView | null): VoiceListenLabels | null {
  const { t } = useTranslation();
  const secondsLeft = useSecondsLeft(view?.state === "reply_window" ? view.endsAt : null);
  if (!view || view.mode !== "wake") return null;
  switch (view.state) {
    case "listening":
      return null;
    case "asleep":
      return {
        short: t("realtimeVoice.listen.asleep"),
        long: t("realtimeVoice.listen.asleepLong"),
        asleep: true,
      };
    case "reply_window": {
      const seconds = secondsLeft ?? 0;
      return {
        short: t("realtimeVoice.listen.replyWindow", { seconds }),
        long: t("realtimeVoice.listen.replyWindowLong", { seconds }),
        asleep: false,
      };
    }
    case "waiting_for_wake":
      return {
        short: t("realtimeVoice.listen.waiting"),
        long: t("realtimeVoice.listen.waitingLong"),
        asleep: true,
      };
  }
}
