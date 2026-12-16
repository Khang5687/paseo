import { Platform } from "react-native";
import type * as NativeAudio from "@getpaseo/expo-two-way-audio";
import type { WakeWordDetector } from "./wake-word-detector-types";

function nativeModule(): typeof NativeAudio {
  return require("@getpaseo/expo-two-way-audio");
}

/** Android binaries from this version on; iOS has no detector yet. */
export function isWakeWordSupported(): boolean {
  return Platform.OS === "android" && nativeModule().hasWakeWord();
}

export function createWakeWordDetector(): WakeWordDetector {
  let subscriptions: { remove(): void }[] = [];
  let threshold = 0.5;

  function unsubscribe(): void {
    for (const subscription of subscriptions) subscription.remove();
    subscriptions = [];
  }

  return {
    async start(options) {
      if (!isWakeWordSupported()) return false;
      const native = nativeModule();
      threshold = options.threshold;
      unsubscribe();
      const listeners = [
        native.addExpoTwoWayAudioEventListener("onWakeWord", (event) => {
          options.onHit({ score: event.score, lagMs: event.lagMs });
        }),
        // Scoring threw; the native detector has already turned itself off.
        native.addExpoTwoWayAudioEventListener("onWakeWordError", (event) => {
          unsubscribe();
          options.onError(event.message);
        }),
      ];
      if (!native.setWakeWord(true, threshold)) {
        for (const listener of listeners) listener.remove();
        options.onError(native.getWakeWordError() ?? "the wake word did not start");
        return false;
      }
      subscriptions = listeners;
      return true;
    },
    stop() {
      unsubscribe();
      if (isWakeWordSupported()) nativeModule().setWakeWord(false, threshold);
    },
    feed() {},
    setThreshold(next) {
      threshold = next;
      if (subscriptions.length > 0) nativeModule().setWakeWord(true, next);
    },
  };
}
