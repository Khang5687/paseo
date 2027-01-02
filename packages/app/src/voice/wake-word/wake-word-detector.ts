// Platforms without a "Hey Jarvis" detector. Android uses wake-word-detector.native.ts, web and
// Electron wake-word-detector.web.ts.
import type { WakeWordDetector } from "./wake-word-detector-types";

export function isWakeWordSupported(): boolean {
  return false;
}

export function createWakeWordDetector(): WakeWordDetector {
  return {
    async start() {
      return false;
    },
    stop() {},
    feed() {},
    setThreshold() {},
  };
}
