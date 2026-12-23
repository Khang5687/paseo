import { AppState, Platform } from "react-native";
import { isNative } from "@/constants/platform";

/**
 * Calls `drop` when the system wants memory back, for the kept workspaces nobody sees. `isShort`
 * says the system asked for it, so nothing should be built ahead either.
 *
 * iOS warns the app. Android 14 and later no longer tell an app on screen that memory is short; it
 * closes apps in the background, the biggest first. So on Android leaving the app is the signal.
 */
export function subscribeWorkspaceDeckMemory(
  drop: (input: { isShort: boolean }) => void,
): () => void {
  if (!isNative) return () => {};
  const subscription =
    Platform.OS === "android"
      ? AppState.addEventListener("change", (state) => {
          if (state === "background") drop({ isShort: false });
        })
      : AppState.addEventListener("memoryWarning", () => drop({ isShort: true }));
  return () => subscription.remove();
}
