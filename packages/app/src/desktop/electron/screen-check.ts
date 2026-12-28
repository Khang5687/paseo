import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { invokeDesktopCommand } from "./invoke";

/** Null when the computer is too slow to say. */
async function isScreenLocked(): Promise<boolean | null> {
  try {
    return await invokeDesktopCommand<boolean | null>("desktop_is_screen_locked");
  } catch (error) {
    // A desktop app that cannot read the lock must not turn every alert into a push.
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
      const locked = await isScreenLocked();
      // Without an answer the host takes the computer for asleep, and pushes.
      if (locked !== null) client.answerScreenCheck(message.payload.requestId, locked);
    },
  });
  return () => {
    unsubscribe();
    void feed
      .release()
      .catch((error) => console.warn("[ScreenCheck] Failed to release the feed", error));
  };
}
