import { useEffect, useRef } from "react";
import { BackHandler, Platform } from "react-native";
import type { BackPressSource } from "./visibility-tracker";

/**
 * Android's hardware Back press.
 *
 * iOS and web have no such press, and `react-native-web`'s `BackHandler` logs an error as soon as
 * anything subscribes, so nothing is registered off Android.
 */
export const systemBackPress: BackPressSource = {
  subscribe(onBackPress) {
    if (Platform.OS !== "android") return () => {};
    const subscription = BackHandler.addEventListener("hardwareBackPress", onBackPress);
    return () => subscription.remove();
  },
};

/** What Android's Back does when nothing takes it: the app goes to the background. */
export function leaveApp(): void {
  BackHandler.exitApp();
}

/**
 * Takes Android's Back while mounted and `active`, for a view that covers part of a screen without
 * a modal. Of several, the one that became active last gets the press.
 */
export function useAndroidBackPress(active: boolean, onBack: () => void): void {
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;
  useEffect(() => {
    if (!active) return undefined;
    return systemBackPress.subscribe(() => {
      onBackRef.current();
      return true;
    });
  }, [active]);
}
