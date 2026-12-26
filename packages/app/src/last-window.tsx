import { File, Paths } from "expo-file-system";
import { useEffect } from "react";
import {
  initialWindowMetrics,
  useSafeAreaFrame,
  useSafeAreaInsets,
  type Metrics,
} from "react-native-safe-area-context";
import { nativeReadyAtPush } from "../modules/paseo-ready-at-push";

const saved = () => new File(Paths.document, "last-window.json");

/** The room the screen has. Without a window, what it was the last time there was one. */
export function windowMetrics(): Metrics | null {
  if (!nativeReadyAtPush || initialWindowMetrics) return initialWindowMetrics;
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
    if (nativeReadyAtPush && frame.width > 0) saved().write(JSON.stringify({ insets, frame }));
  }, [insets, frame]);
  return null;
}
