import type { Theme } from "@/styles/theme";
import { useMemo } from "react";
import type { AgentScreenReadySyncState } from "@/hooks/use-agent-screen-state-machine";
import { useTranslation } from "react-i18next";
import { withUnistyles } from "react-native-unistyles";
import { ToastViewport, type ToastState } from "@/components/toast-host";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { selectAgentTimelineTurnPresentation, useSessionStore } from "@/stores/session-store";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { useSlowMessages } from "./use-slow-messages";

const spinnerColor = (theme: Theme) => ({ color: theme.colors.foreground });
const ThemedLoadingSpinner = withUnistyles(LoadingSpinner);
const keepUntilSynchronized = () => {};

export function TimelineSyncStatus({
  serverId,
  agentId,
  sync,
  toast,
  onDismiss,
}: {
  serverId: string;
  agentId: string | undefined;
  sync: AgentScreenReadySyncState | null;
  toast: ToastState | null;
  onDismiss: (id: number) => void;
}) {
  const { t } = useTranslation();
  const isAwaitingMessages = useSessionStore((session) =>
    agentId
      ? selectAgentTimelineTurnPresentation(session.sessions[serverId], agentId).isAwaitingMessages
      : false,
  );
  // The chat's own line names the wait from then on, so the toast does not say it twice.
  const chatSaysSo = useSlowMessages(isAwaitingMessages);
  let state: "reconnecting" | "updating" | null = null;
  if (sync?.status === "reconnecting") state = "reconnecting";
  else if (sync?.status === "catching_up" && sync.ui === "status" && !chatSaysSo) {
    state = "updating";
  }
  const label = state ? t(`agentPanel.states.${state}`) : null;
  const syncToast = useMemo<ToastState | null>(
    () =>
      state && label
        ? {
            id: state === "reconnecting" ? 1 : 2,
            content: label,
            nativeMessage: label,
            icon: <ThemedLoadingSpinner size={18} uniProps={spinnerColor} />,
            variant: "default",
            durationMs: null,
            testID: `agent-${state}-toast`,
            ...(state === "reconnecting"
              ? { onPress: () => getHostRuntimeStore().reconnectNow(serverId) }
              : {}),
          }
        : null,
    [state, label, serverId],
  );
  return (
    <ToastViewport
      toast={toast ?? syncToast}
      onDismiss={toast ? onDismiss : keepUntilSynchronized}
      placement="panel"
    />
  );
}
