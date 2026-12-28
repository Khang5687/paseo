import { listenToDesktopEvent } from "./events";
import { invokeDesktopCommand } from "./invoke";

/** Says whether the computer's screen is off: at once, and each time it changes. */
export function subscribeDesktopScreenOff(listener: (off: boolean) => void): () => void {
  let stopped = false;
  let heard = false;
  let unlisten: (() => void) | null = null;

  const start = async () => {
    const stop = await listenToDesktopEvent<{ off: boolean }>("screen-off", ({ off }) => {
      heard = true;
      if (!stopped) listener(off);
    });
    if (stopped) {
      stop();
      return;
    }
    unlisten = stop;
    const off = await invokeDesktopCommand<boolean>("desktop_is_screen_off");
    // An event that came in the meantime is newer than this answer.
    if (!stopped && !heard) listener(off);
  };
  start().catch((error: unknown) => {
    console.warn("[ScreenOff] Failed to watch the screen", error);
  });

  return () => {
    stopped = true;
    unlisten?.();
  };
}
