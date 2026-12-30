import { useEffect } from "react";
import { router } from "expo-router";
import { nativeReadyAtPush } from "../../modules/paseo-ready-at-push";
import { useAppVisible } from "@/hooks/use-app-visible";
import { useAppSettings } from "@/hooks/use-settings";
import { hostSupportsFeature } from "@/runtime/host-features";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { readyAtPush } from ".";
import { sendReadyLog } from "./log";

/** The first screen and its news come before the log. */
const LOG_DELAY_MS = 5_000;

/** Mounted once, at the app's root. See docs/ready-at-push.md. */
export function ReadyAtPushHost(): null {
  const { settings, isLoading } = useAppSettings();
  const isVisible = useAppVisible();

  useEffect(() => {
    if (!isLoading) nativeReadyAtPush?.setEnabled(settings.readyAtPush);
  }, [isLoading, settings.readyAtPush]);

  useEffect(() => {
    readyAtPush.onOpened((opening) => {
      // The icon opens the app where it always does.
      if (opening === "icon") router.replace("/");
    });
  }, []);

  useEffect(() => {
    if (!nativeReadyAtPush || !isVisible) return undefined;
    const native = nativeReadyAtPush;
    const timer = setTimeout(() => {
      void sendReadyLog({
        unsent: () => native.unsentLog(),
        sent: (entries) => native.logSent(entries),
        send: async (serverId, entries) => {
          const { serverInfo } = useSessionStore.getState().sessions[serverId] ?? {};
          const client = getHostRuntimeStore().getClient(serverId);
          if (!client?.isConnected || !hostSupportsFeature(serverInfo, "readyAtPushLog"))
            return false;
          await client.recordReadyAtPush(entries);
          return true;
        },
      }).catch((error) => console.warn("[ReadyAtPush] the log was not sent", error));
    }, LOG_DELAY_MS);
    return () => clearTimeout(timer);
  }, [isVisible]);

  return null;
}
