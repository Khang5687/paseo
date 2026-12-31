import { requireOptionalNativeModule } from "expo-modules-core";

// Keeps photo sends going after the app leaves the screen. Android: a short foreground service
// with a "Sending 4 photos to <chat>" notice that also keeps JS timers running
// (android/src/main/java/sh/paseo/sendkeepalive/PaseoSendService.kt). iOS: the background-task
// grace. See docs/send-in-background.md.

export interface SendKeepAlive {
  /** Starts, or updates the notice. False when the system refuses (app already in background). */
  start(title: string, channelName: string): boolean;
  stop(): void;
}

/** The JS task the Android service runs; it resolves when the to-send list is empty. */
export const SEND_KEEP_ALIVE_TASK = "PaseoSendInBackground";

/** Null on web and in a native binary built before the module. */
export const sendKeepAlive = requireOptionalNativeModule<SendKeepAlive>("PaseoSendKeepAlive");
