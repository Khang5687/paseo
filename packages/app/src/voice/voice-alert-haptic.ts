import * as Haptics from "expo-haptics";
import { supportsTouchHaptics } from "@/constants/touch-timing";

/**
 * The phone buzz for a host's `voice.alert`: a light tap when the mic wakes, a warning pattern
 * when the owner has talked for 10 s and no words came. Unknown kinds buzz nothing.
 */
export function buzzForVoiceAlert(kind: string): void {
  if (!supportsTouchHaptics) return;
  if (kind === "wake") {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
  } else if (kind === "no_text") {
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
  }
}
