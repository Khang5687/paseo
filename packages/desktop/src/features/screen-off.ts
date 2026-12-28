import { BrowserWindow, powerMonitor } from "electron";

// Renderer listens through listenToDesktopEvent("screen-off") and tells the hosts.
const SCREEN_OFF_EVENT = "paseo:event:screen-off";
const RETURN_CHECK_INTERVAL_MS = 5_000;

export interface ScreenPower {
  on(event: "suspend" | "resume" | "lock-screen" | "unlock-screen", listener: () => void): unknown;
  getSystemIdleTime(): number;
}

/**
 * Whether nobody can see this computer's screen: it is locked, or the computer went to sleep and
 * nobody touched it since. Waking up is no sign of a user: a Mac with its lid closed wakes about
 * every 20 minutes for a moment, and its apps run and answer their hosts then.
 */
export function watchScreenOff(
  power: ScreenPower,
  onChange: (off: boolean) => void,
): () => boolean {
  let locked = false;
  let slept = false;
  let wokeAt = 0;
  let returnCheck: ReturnType<typeof setInterval> | null = null;
  let reported = false;

  const update = () => {
    const off = locked || slept;
    if (off === reported) return;
    reported = off;
    onChange(off);
  };
  const stopReturnCheck = () => {
    if (returnCheck) clearInterval(returnCheck);
    returnCheck = null;
  };
  const checkReturn = () => {
    // Whole seconds, rounded down. Counted from the wake-up, because the time asleep may or may not
    // be in the idle time.
    const idleMs = (power.getSystemIdleTime() + 1) * 1000;
    if (idleMs > Date.now() - wokeAt) return;
    stopReturnCheck();
    slept = false;
    update();
  };

  power.on("suspend", () => {
    stopReturnCheck();
    slept = true;
    update();
  });
  power.on("resume", () => {
    if (!slept) return;
    stopReturnCheck();
    wokeAt = Date.now();
    returnCheck = setInterval(checkReturn, RETURN_CHECK_INTERVAL_MS);
  });
  power.on("lock-screen", () => {
    locked = true;
    update();
  });
  power.on("unlock-screen", () => {
    stopReturnCheck();
    locked = false;
    slept = false;
    update();
  });
  return () => reported;
}

export function registerScreenOff(): () => boolean {
  return watchScreenOff(powerMonitor, (off) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send(SCREEN_OFF_EVENT, { off });
    }
  });
}
