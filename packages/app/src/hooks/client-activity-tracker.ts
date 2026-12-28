/** While a terminal is on screen: the host clears its attention mark when it hears of a viewer. */
export const TERMINAL_VIEW_HEARTBEAT_INTERVAL_MS = 15_000;
/** The host forgets a device's push token after 48 hours without a heartbeat. */
export const PUSH_LEASE_HEARTBEAT_INTERVAL_MS = 6 * 60 * 60_000;
export const ACTIVITY_HEARTBEAT_THROTTLE_MS = 5_000;
/**
 * The system reports idle time in whole seconds, so the moment worked out from two reports of the
 * same idle spell can differ by a second. That is no new activity.
 */
const SYSTEM_IDLE_PRECISION_MS = 2_000;

export interface HeartbeatPayload {
  deviceType: "web" | "mobile";
  focusedAgentId: string | null;
  focusedTerminalId: string | null;
  lastActivityAt: string;
  appVisible: boolean;
  appVisibilityChangedAt?: string;
  screenOff?: boolean;
}

export interface HeartbeatClient {
  readonly isConnected: boolean;
  sendHeartbeat(payload: HeartbeatPayload): void;
}

export interface ClientActivityTrackerInput {
  client: HeartbeatClient;
  deviceType: "web" | "mobile";
  initialFocusedAgentId: string | null;
  initialFocusedTerminalId: string | null;
  initialAppVisible: boolean;
  now: () => number;
  onAppResumed?: (awayMs: number) => void;
}

export interface ClientActivityTracker {
  recordUserActivity(): void;
  maybeSendImmediateHeartbeat(): void;
  setFocusedAgentId(id: string | null): void;
  setFocusedTerminalId(id: string | null): void;
  notifyAppVisibility(visible: boolean): { changed: boolean };
  notifySystemIdleMs(idleMs: number | null): void;
  notifyScreenOff(off: boolean): void;
  sendHeartbeat(): void;
  sendTerminalViewHeartbeat(): void;
  dispose(): void;
}

/**
 * Tells the host who is at this device. The host compares the time of the last activity with its own
 * clock, so an activity it already knows needs no repeating: a heartbeat goes out when something in
 * it changed, and an app nobody touches sends one every few hours.
 */
export function createClientActivityTracker(
  input: ClientActivityTrackerInput,
): ClientActivityTracker {
  const { client, deviceType, now, onAppResumed } = input;
  let lastActivityAtMs = now();
  let appVisible = input.initialAppVisible;
  let appVisibilityChangedAtMs = now();
  let backgroundedAtMs: number | null = appVisible ? null : now();
  let focusedAgentId = input.initialFocusedAgentId;
  let focusedTerminalId = input.initialFocusedTerminalId;
  let lastImmediateHeartbeatAtMs = 0;
  let reportedActivityAtMs = 0;
  let throttledHeartbeat: ReturnType<typeof setTimeout> | null = null;
  let screenOff = false;

  function sendHeartbeat(): void {
    if (!client.isConnected) return;
    reportedActivityAtMs = lastActivityAtMs;
    client.sendHeartbeat({
      deviceType,
      focusedAgentId,
      focusedTerminalId,
      lastActivityAt: new Date(lastActivityAtMs).toISOString(),
      appVisible,
      appVisibilityChangedAt: new Date(appVisibilityChangedAtMs).toISOString(),
      ...(screenOff ? { screenOff } : {}),
    });
  }

  function recordUserActivity(): void {
    lastActivityAtMs = now();
  }

  function maybeSendImmediateHeartbeat(): void {
    if (!client.isConnected) return;
    const t = now();
    const waitMs = lastImmediateHeartbeatAtMs + ACTIVITY_HEARTBEAT_THROTTLE_MS - t;
    if (waitMs > 0) {
      throttledHeartbeat ??= setTimeout(() => {
        throttledHeartbeat = null;
        if (lastActivityAtMs > reportedActivityAtMs) maybeSendImmediateHeartbeat();
      }, waitMs);
      return;
    }
    lastImmediateHeartbeatAtMs = t;
    sendHeartbeat();
  }

  return {
    recordUserActivity,
    maybeSendImmediateHeartbeat,
    setFocusedAgentId(id) {
      if (focusedAgentId === id) return;
      focusedAgentId = id;
      recordUserActivity();
      sendHeartbeat();
    },
    setFocusedTerminalId(id) {
      if (focusedTerminalId === id) return;
      focusedTerminalId = id;
      recordUserActivity();
      sendHeartbeat();
    },
    notifyAppVisibility(nextVisible) {
      if (appVisible === nextVisible) return { changed: false };
      appVisible = nextVisible;
      appVisibilityChangedAtMs = now();
      if (!nextVisible) {
        backgroundedAtMs = now();
        return { changed: true };
      }
      const at = backgroundedAtMs;
      backgroundedAtMs = null;
      if (at !== null) {
        onAppResumed?.(Math.max(0, now() - at));
      }
      recordUserActivity();
      return { changed: true };
    },
    notifySystemIdleMs(idleMs) {
      if (idleMs === null) return;
      const systemLastActivityAtMs = now() - idleMs;
      if (systemLastActivityAtMs > lastActivityAtMs) {
        lastActivityAtMs = systemLastActivityAtMs;
      }
      if (lastActivityAtMs - reportedActivityAtMs > SYSTEM_IDLE_PRECISION_MS) sendHeartbeat();
    },
    notifyScreenOff(off) {
      if (screenOff === off) return;
      screenOff = off;
      sendHeartbeat();
    },
    sendHeartbeat,
    sendTerminalViewHeartbeat() {
      if (appVisible && focusedTerminalId !== null) sendHeartbeat();
    },
    dispose() {
      if (throttledHeartbeat) clearTimeout(throttledHeartbeat);
      throttledHeartbeat = null;
    },
  };
}
