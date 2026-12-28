import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { invokeDesktopCommand } from "./invoke";

async function isScreenLocked(): Promise<boolean> {
  try {
    return (await invokeDesktopCommand<unknown>("desktop_is_screen_locked")) === true;
  } catch (error) {
    // The host must get an answer: without one it takes the computer for asleep.
    console.warn("[ScreenCheck] Failed to read the screen lock", error);
    return false;
  }
}

/** A host asks this after it gave the computer an alert, and pushes to the phone if it is locked. */
export function answerScreenChecks(client: DaemonClient): () => void {
  const feed = client.observeEvents(["client.screen.check.request"]);
  const unsubscribe = feed.subscribe({
    snapshot: () => {},
    update: async (message) => {
      if (message.type !== "client.screen.check.request") return;
      client.answerScreenCheck(message.payload.requestId, await isScreenLocked());
    },
  });
  return () => {
    unsubscribe();
    void feed
      .release()
      .catch((error) => console.warn("[ScreenCheck] Failed to release the feed", error));
  };
}
