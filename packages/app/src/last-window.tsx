import { File, Paths } from "expo-file-system";
import { useEffect } from "react";
import {
  useSafeAreaFrame,
  useSafeAreaInsets,
  type Metrics,
} from "react-native-safe-area-context";
import { nativeReadyAtPush } from "../modules/paseo-ready-at-push";
import { readyAtPush } from "@/ready-at-push";

const saved = () => new File(Paths.document, "last-window.json");

/** Without a window: the room the screen had the last time there was one. */
export function lastWindowMetrics(): Metrics | null {
  if (!readyAtPush.chat()) return null;
  try {
    return JSON.parse(saved().textSync()) as Metrics;
  } catch {
    return null;
  }
}

export function SaveWindowMetrics(): null {
  const insets = useSafeAreaInsets();
  const frame = useSafeAreaFrame();
  useEffect(() => {
    if (!nativeReadyAtPush || frame.width === 0) return;
    try {
      saved().write(JSON.stringify({ insets, frame }));
    } catch (error) {
      // A full disk: the next chat built at a push then takes its place a moment later.
      console.warn("[ReadyAtPush] the size of the window was not saved", error);
    }
  }, [insets, frame]);
  return null;
}
