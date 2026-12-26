import { useEffect, useSyncExternalStore } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import * as SplashScreen from "expo-splash-screen";

// Android hands its splash to the app in a way the app cannot time: the system can show one app
// frame before its copy of the splash draws, and a frame the app draws first can be empty. So the
// native splash leaves as soon as React commits this screen, which looks the same as the splash,
// and this screen covers the app until launch is done.

// The splash colours from the expo-splash-screen entry in app.config.js. Android picks them from
// the system dark mode, not from the app theme.
const SPLASH_BACKGROUND = { dark: "#000000", light: "#ffffff" } as const;
// Android draws a splash icon without a background inside a 192dp circle.
const ICON_CIRCLE_SIZE = 192;
// The splash icon's glyph is 135dp wide, which the logo's glyph reaches at this SVG size.
const LOGO_SIZE = 182;
const EXIT_MS = 200;

let launchDone = false;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function isLaunchDone(): boolean {
  return launchDone;
}

/** Lab: Android's side reads this line and takes the picture off. */
function say(text: string): void {
  (globalThis as { nativeLoggingHook?: (text: string, level: number) => void }).nativeLoggingHook?.(
    text,
    1,
  );
}

/** Android: this screen covers the app until launch is done, then fades out. */
export const launchSurface = {
  keep(): void {
    void SplashScreen.preventAutoHideAsync().catch(() => undefined);
    // The system's copy of the splash fades over this screen, which looks the same.
    SplashScreen.setOptions({ duration: 150, fade: true });
  },
  leave(): void {
    if (launchDone) return;
    launchDone = true;
    say("LAUNCH-DONE");
    for (const listener of listeners) listener();
  },
};

/** Trial: a picture of the last screen covers the launch, from Android's side. This view says when it may leave. */
function PictureEnd() {
  const leaving = useSyncExternalStore(subscribe, isLaunchDone);
  useEffect(() => {
    SplashScreen.hide();
  }, []);
  say(`LAUNCH-SCREEN ${leaving}`);
  if (!leaving) return null;
  return <View testID="launch-done" collapsable={false} pointerEvents="none" style={styles.end} />;
}
export { PictureEnd as LaunchScreen };

const styles = StyleSheet.create({
  end: { position: "absolute", width: 1, height: 1 },
});
