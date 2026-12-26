import { useEffect } from "react";
import { AppState, Dimensions, Platform } from "react-native";
import { usePathname } from "expo-router";
import { useIsCompactFormFactor } from "@/constants/layout";
import { getIsElectron, isNative } from "@/constants/platform";
import { usePointerCapabilities } from "@/hooks/pointer-capabilities";
import { useAppSettings } from "@/hooks/use-settings";
import { useReadyChat } from "@/ready-at-push";
import { hostSupportsFeature } from "@/runtime/host-features";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { resolveTapForm, resolveTapPlatform, screenForPathname, tapRecorder } from "./taps";
import { useUsageStoreHost } from "./use-usage-store-report";

/** The chat on screen as a key that stays on this device, or null when none is. */
function useShownChatKey(): string | null {
  return useSessionStore((state) => {
    for (const [serverId, session] of Object.entries(state.sessions)) {
      if (session.focusedAgentId) return `${serverId}\u0000${session.focusedAgentId}`;
    }
    return null;
  });
}

/**
 * Feeds the tap recorder (docs/usage-page.md): the "Record my taps" setting, the kind of device,
 * the screen and chat on show, and where batches go. Taps go only to the host whose usage store
 * the Agent usage page reads, so each tap is counted once; a host that cannot take them gets none.
 */
export function TapRecorderHost(): null {
  const { settings, isLoading } = useAppSettings();
  // A chat built without a window is no page he opened.
  const isSeen = useReadyChat() === null;
  const enabled = isSeen && !isLoading && settings.recordTaps;
  const compactWindow = useIsCompactFormFactor();
  const { finePointer } = usePointerCapabilities();
  const pathname = usePathname();
  const chatKey = useShownChatKey();
  const host = useUsageStoreHost();
  const serverId = host?.serverId ?? null;
  const takesTaps = useSessionStore((state) =>
    serverId ? hostSupportsFeature(state.sessions[serverId]?.serverInfo, "usageTaps") : false,
  );

  useEffect(() => {
    tapRecorder.setEnabled(enabled);
  }, [enabled]);

  useEffect(() => {
    const screen = Dimensions.get("screen");
    tapRecorder.setDevice({
      platform: resolveTapPlatform(Platform.OS, getIsElectron()),
      form: resolveTapForm({
        native: isNative,
        screenShortSide: Math.min(screen.width, screen.height),
        compactWindow,
        finePointer,
      }),
    });
  }, [compactWindow, finePointer]);

  useEffect(() => {
    if (!serverId || !takesTaps) {
      tapRecorder.setSender(null);
      return;
    }
    tapRecorder.setSender(async (taps) => {
      const client = getHostRuntimeStore().getClient(serverId);
      if (client) await client.recordUsageTaps(taps);
    });
  }, [serverId, takesTaps]);

  // These run after `setEnabled` above, so the screen and chat the app opens on count too.
  useEffect(() => {
    tapRecorder.showScreen(screenForPathname(pathname));
  }, [pathname, enabled]);

  useEffect(() => {
    tapRecorder.showChat(chatKey);
  }, [chatKey, enabled]);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") tapRecorder.flush();
    });
    return () => subscription.remove();
  }, []);

  return null;
}
