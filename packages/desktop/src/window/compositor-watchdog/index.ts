import { app, type BrowserWindow, powerMonitor, screen } from "electron";

// COMPAT(darwinCompositorWatchdog): added in v0.1.78, target removal after
// 2026-11-19. Workaround for Electron/Chromium macOS display-sleep compositor
// stalls; re-test when Electron/Chromium is upgraded.

// Every probe wakes the renderer and the GPU process and draws one frame, so an idle window is
// probed rarely. The stall starts at a display wake: after one, and while frames are missing, the
// probe runs at the close pace.
const IDLE_PROBE_INTERVAL_MS = 30_000;
const CLOSE_PROBE_INTERVAL_MS = 2_000;
// How long the close pace lasts after a display may have woken.
const CLOSE_WATCH_MS = 30_000;
// macOS does not tell when only the display sleeps, but that takes a minute without input. A probe
// that finds nobody was active for this long makes the next input count as a display wake.
const AWAY_AFTER_SECONDS = 30;
// A probed frame must arrive within this window or the probe counts as stalled.
const FRAME_PROBE_DEADLINE_MS = 300;
// Consecutive stalled probes before the watchdog restarts the GPU process (~6 s).
const FRAME_STALL_CHECKS_TO_RECOVER = 3;
// Minimum gap between GPU-process restarts.
const COMPOSITOR_RECOVERY_COOLDOWN_MS = 60_000;
// Grace period for Chromium to relaunch the GPU process before probing resumes.
const GPU_RELAUNCH_GRACE_MS = 5_000;
// Stop restarting the GPU process after this many tries without frames returning.
const MAX_CONSECUTIVE_RECOVERIES = 3;

// Resolves { producedFrame, visibilityState } for the renderer. The frame is
// requested with requestAnimationFrame; setTimeout (not vsync-driven) bounds the
// wait so the probe always resolves even when frame production has stopped.
const FRAME_PROBE_SOURCE = `new Promise((resolve) => {
  let settled = false;
  const finish = (producedFrame) => {
    if (settled) return;
    settled = true;
    resolve({ producedFrame, visibilityState: document.visibilityState });
  };
  requestAnimationFrame(() => finish(true));
  setTimeout(() => finish(false), ${FRAME_PROBE_DEADLINE_MS});
})`;

interface FrameStallState {
  stalledChecks: number;
  recovering: boolean;
  msSinceLastRecovery: number;
  consecutiveRecoveries: number;
}

export function shouldRecoverFromFrameStall(state: FrameStallState): boolean {
  return (
    state.stalledChecks >= FRAME_STALL_CHECKS_TO_RECOVER &&
    !state.recovering &&
    state.msSinceLastRecovery >= COMPOSITOR_RECOVERY_COOLDOWN_MS &&
    state.consecutiveRecoveries < MAX_CONSECUTIVE_RECOVERIES
  );
}

function findGpuProcessPid(): number | null {
  for (const metric of app.getAppMetrics()) {
    if (metric.type === "GPU") {
      return metric.pid;
    }
  }
  return null;
}

// macOS display sleep can leave Chromium's GPU-process display link (the vsync
// source that drives frame production) stuck on a stale display. The compositor
// then stops producing frames and the window looks frozen: unresponsive to
// clicks and keys even though the renderer and every process stay alive. This
// watchdog asks the renderer for a frame and, on a sustained stall, restarts the
// GPU process so Chromium rebuilds the display link.
export function setupDarwinCompositorWatchdog(win: BrowserWindow): void {
  if (process.platform !== "darwin") {
    return;
  }

  // Deliberately do NOT call win.webContents.setBackgroundThrottling(false) here.
  // Disabling background throttling keeps Chromium's compositor producing frames
  // continuously, which pins ProMotion displays at their max refresh rate (120Hz)
  // forever and drains the battery even while the app sits idle. The probe does
  // not need it: the visibility guards below (screen lock / isVisible /
  // isMinimized / document.visibilityState) already skip windows that legitimately
  // stop producing frames, so throttling cannot fool the probe into a false stall.
  // The freeze this watchdog targets happens while the window is visible and
  // focused (just after display wake), where background throttling never applies.

  let stalledChecks = 0;
  let recovering = false;
  let lastRecoveryAt = 0;
  let consecutiveRecoveries = 0;
  let screenLocked = false;
  let watchCloselyUntil = 0;
  let awaitingInput = false;
  let lastProbeAt = 0;
  let probeTimer: NodeJS.Timeout | null = null;

  const recoverCompositor = async () => {
    recovering = true;
    lastRecoveryAt = Date.now();
    consecutiveRecoveries += 1;
    stalledChecks = 0;
    const gpuPid = findGpuProcessPid();
    console.warn(
      `[compositor-watchdog] Desktop window stopped producing frames; restarting GPU process ` +
        `(pid=${gpuPid ?? "unknown"}, attempt ${consecutiveRecoveries}) to recover`,
    );
    if (gpuPid !== null) {
      try {
        process.kill(gpuPid, "SIGKILL");
      } catch (error) {
        console.warn("[compositor-watchdog] Could not restart GPU process", error);
      }
    }
    await new Promise((resolve) => setTimeout(resolve, GPU_RELAUNCH_GRACE_MS));
    recovering = false;
    watchClosely();
  };

  const probeFrameProduction = async () => {
    if (recovering) return;

    let result: { producedFrame?: unknown; visibilityState?: unknown } | null;
    try {
      result = await win.webContents.executeJavaScript(FRAME_PROBE_SOURCE);
    } catch {
      return;
    }
    if (!result || result.visibilityState !== "visible") {
      stalledChecks = 0;
      return;
    }
    if (result.producedFrame === true) {
      stalledChecks = 0;
      consecutiveRecoveries = 0;
      return;
    }

    stalledChecks += 1;
    probeSoon();
    if (
      shouldRecoverFromFrameStall({
        stalledChecks,
        recovering,
        msSinceLastRecovery: Date.now() - lastRecoveryAt,
        consecutiveRecoveries,
      })
    ) {
      void recoverCompositor();
    }
  };

  // A freeze is only meaningful, and only distinguishable from a normal idle
  // window, while the window is actually on screen. A locked screen, a
  // minimized window, or a hidden one legitimately stops producing frames, and
  // needs no timer: unlocking, restoring or showing starts it again.
  const canBeSeen = () =>
    !win.isDestroyed() && !screenLocked && win.isVisible() && !win.isMinimized();

  const scheduleProbe = (delayMs: number) => {
    if (probeTimer) clearTimeout(probeTimer);
    probeTimer = setTimeout(() => {
      probeTimer = null;
      if (!canBeSeen()) {
        stalledChecks = 0;
        return;
      }
      lastProbeAt = Date.now();
      if (powerMonitor.getSystemIdleTime() >= AWAY_AFTER_SECONDS) awaitInput();
      // Back, through input this window did not get: another app, or a web page in the window.
      else if (awaitingInput) noteReturn();
      // Set before the answer, which a hung renderer never gives.
      scheduleProbe(
        lastProbeAt < watchCloselyUntil ? CLOSE_PROBE_INTERVAL_MS : IDLE_PROBE_INTERVAL_MS,
      );
      void probeFrameProduction();
    }, delayMs);
  };

  // Probes keep their distance, so that a burst of events cannot count as a sustained stall.
  const probeSoon = () => {
    if (!canBeSeen()) return;
    const waitMs = lastProbeAt + CLOSE_PROBE_INTERVAL_MS - Date.now();
    // The clock can be set back in between.
    scheduleProbe(Math.min(CLOSE_PROBE_INTERVAL_MS, Math.max(0, waitMs)));
  };
  const watchClosely = () => {
    watchCloselyUntil = Date.now() + CLOSE_WATCH_MS;
    probeSoon();
  };

  // Listening all the time would run this process for every mouse move.
  const noteReturn = () => {
    awaitingInput = false;
    win.webContents.off("input-event", handleInputAfterAway);
    watchCloselyUntil = Date.now() + CLOSE_WATCH_MS;
  };
  const handleInputAfterAway = () => {
    noteReturn();
    probeSoon();
  };
  const awaitInput = () => {
    if (awaitingInput) return;
    awaitingInput = true;
    win.webContents.on("input-event", handleInputAfterAway);
  };

  const handleScreenLocked = () => {
    screenLocked = true;
    stalledChecks = 0;
  };
  const handleScreenUnlocked = () => {
    screenLocked = false;
    stalledChecks = 0;
    watchClosely();
  };
  powerMonitor.on("lock-screen", handleScreenLocked);
  powerMonitor.on("unlock-screen", handleScreenUnlocked);
  powerMonitor.on("resume", watchClosely);
  screen.on("display-added", watchClosely);
  screen.on("display-removed", watchClosely);
  screen.on("display-metrics-changed", watchClosely);
  // macOS also sends "show" for a window that was covered, as it is while the display sleeps.
  win.on("show", watchClosely);
  win.on("restore", watchClosely);
  win.on("focus", probeSoon);
  watchClosely();

  win.once("closed", () => {
    if (probeTimer) clearTimeout(probeTimer);
    powerMonitor.off("lock-screen", handleScreenLocked);
    powerMonitor.off("unlock-screen", handleScreenUnlocked);
    powerMonitor.off("resume", watchClosely);
    screen.off("display-added", watchClosely);
    screen.off("display-removed", watchClosely);
    screen.off("display-metrics-changed", watchClosely);
  });
}
