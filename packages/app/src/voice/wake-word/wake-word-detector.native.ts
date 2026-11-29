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
  let subscription: { remove(): void } | null = null;
  let threshold = 0.5;

  return {
    async start(options) {
      if (!isWakeWordSupported()) return false;
      const native = nativeModule();
      threshold = options.threshold;
      subscription?.remove();
      subscription = null;
      const listener = native.addExpoTwoWayAudioEventListener("onWakeWord", (event) => {
        options.onHit({ score: event.score, lagMs: event.lagMs });
      });
      if (!native.setWakeWord(true, threshold)) {
        listener.remove();
        return false;
      }
      subscription = listener;
      return true;
    },
    stop() {
      subscription?.remove();
      subscription = null;
      if (isWakeWordSupported()) nativeModule().setWakeWord(false, threshold);
    },
    feed() {},
    setThreshold(next) {
      threshold = next;
      if (subscription) nativeModule().setWakeWord(true, next);
    },
  };
}
