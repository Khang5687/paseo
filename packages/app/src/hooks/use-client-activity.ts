import { useEffect, useRef } from "react";
import { AppState } from "react-native";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { getIsElectron, isWeb, isNative } from "@/constants/platform";
import { subscribeDesktopSystemIdle } from "@/desktop/electron/idle";
import { subscribeDesktopScreenOff } from "@/desktop/electron/screen-off";
import {
  type ClientActivityTracker,
  createClientActivityTracker,
  PUSH_LEASE_HEARTBEAT_INTERVAL_MS,
  TERMINAL_VIEW_HEARTBEAT_INTERVAL_MS,
} from "./client-activity-tracker";
import { subscribeNativeUserActivity } from "./native-user-activity";

interface ClientActivityOptions {
  client: DaemonClient;
  focusedAgentId: string | null;
  focusedTerminalId: string | null;
  onAppResumed?: (awayMs: number) => void;
}

/**
 * Handles client activity reporting:
 * - A heartbeat when the user did something, moved the focus, or the app was shown or hidden
 * - App visibility tracking
 * - Records lastActivityAt only on real user activity (not on heartbeat)
 */
export function useClientActivity({
  client,
  focusedAgentId,
  focusedTerminalId,
  onAppResumed,
}: ClientActivityOptions): void {
  const onAppResumedRef = useRef(onAppResumed);
  onAppResumedRef.current = onAppResumed;

  const clientRef = useRef(client);
  clientRef.current = client;

  const trackerRef = useRef<ClientActivityTracker | null>(null);
  if (!trackerRef.current) {
    trackerRef.current = createClientActivityTracker({
      client: {
        get isConnected() {
          return clientRef.current.isConnected;
        },
        sendHeartbeat(payload) {
          clientRef.current.sendHeartbeat(payload);
        },
      },
      deviceType: isWeb ? "web" : "mobile",
      initialFocusedAgentId: focusedAgentId,
      initialFocusedTerminalId: focusedTerminalId,
      initialAppVisible: AppState.currentState === "active",
      now: () => Date.now(),
      onAppResumed: (awayMs) => onAppResumedRef.current?.(awayMs),
    });
  }
  const tracker = trackerRef.current;

  // Track app visibility via AppState (native).
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextState) => {
      tracker.notifyAppVisibility(nextState === "active");
      tracker.sendHeartbeat();
    });
    return () => subscription.remove();
  }, [tracker]);

  // Track touches and typing on native, where the DOM listeners below don't exist.
  useEffect(() => {
    if (!isNative) return;
    return subscribeNativeUserActivity(() => {
      tracker.recordUserActivity();
      tracker.maybeSendImmediateHeartbeat();
    });
  }, [tracker]);

  // Track user activity and visibility on web.
  useEffect(() => {
    if (isNative) return;
    if (typeof document === "undefined") return;

    const handleUserActivity = () => {
      tracker.recordUserActivity();
      tracker.maybeSendImmediateHeartbeat();
    };

    const handleVisibilityChange = () => {
      const visible = document.visibilityState === "visible";
      const { changed } = tracker.notifyAppVisibility(visible);
      if (changed) tracker.sendHeartbeat();
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("focus", handleUserActivity);
    window.addEventListener("pointerdown", handleUserActivity, { passive: true });
    window.addEventListener("keydown", handleUserActivity);
    window.addEventListener("wheel", handleUserActivity, { passive: true });
    window.addEventListener("touchstart", handleUserActivity, { passive: true });

    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("focus", handleUserActivity);
      window.removeEventListener("pointerdown", handleUserActivity);
      window.removeEventListener("keydown", handleUserActivity);
      window.removeEventListener("wheel", handleUserActivity);
      window.removeEventListener("touchstart", handleUserActivity);
    };
  }, [tracker]);

  // Track OS-wide activity in Electron so backgrounded desktop windows still report presence.
  useEffect(() => {
    if (!getIsElectron()) return;
    return subscribeDesktopSystemIdle(tracker.notifySystemIdleMs);
  }, [tracker]);

  // A locked or sleeping computer still answers now and then, but nobody sees its alerts.
  useEffect(() => {
    if (!getIsElectron()) return;
    return subscribeDesktopScreenOff(tracker.notifyScreenOff);
  }, [tracker]);

  // Send heartbeat on focused agent change.
  useEffect(() => {
    tracker.setFocusedAgentId(focusedAgentId);
  }, [focusedAgentId, tracker]);

  // Send heartbeat on focused terminal change.
  useEffect(() => {
    tracker.setFocusedTerminalId(focusedTerminalId);
  }, [focusedTerminalId, tracker]);

  useEffect(() => {
    if (focusedTerminalId === null) return;
    const interval = setInterval(
      tracker.sendTerminalViewHeartbeat,
      TERMINAL_VIEW_HEARTBEAT_INTERVAL_MS,
    );
    return () => clearInterval(interval);
  }, [focusedTerminalId, tracker]);

  // The host forgets a client's presence with its connection.
  useEffect(
    () =>
      client.subscribeConnectionStatus((state) => {
        if (state.status === "connected") tracker.sendHeartbeat();
      }),
    [client, tracker],
  );

  useEffect(() => {
    const interval = setInterval(tracker.sendHeartbeat, PUSH_LEASE_HEARTBEAT_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [tracker]);

  useEffect(() => tracker.dispose, [tracker]);
}
