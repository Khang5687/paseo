import type { AgentScreenReadySyncState } from "@/hooks/use-agent-screen-state-machine";
import { useCallback } from "react";
import { PanelProgressToast, type PanelProgress } from "@/components/panel-progress-toast";
import type { ToastState } from "@/components/toast-host";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { selectAgentTimelineTurnPresentation, useSessionStore } from "@/stores/session-store";
import { useSlowMessages } from "./use-slow-messages";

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
  const isAwaitingMessages = useSessionStore((session) =>
    agentId
      ? selectAgentTimelineTurnPresentation(session.sessions[serverId], agentId).isAwaitingMessages
      : false,
  );
  // The chat's own line names the wait from then on, so the toast does not say it twice.
  const chatSaysSo = useSlowMessages(isAwaitingMessages);
  const reconnectNow = useCallback(() => {
    getHostRuntimeStore().reconnectNow(serverId);
  }, [serverId]);
  let progress: PanelProgress | null = null;
  if (sync?.status === "reconnecting") progress = "reconnecting";
  else if (sync?.status === "catching_up" && sync.ui === "status" && !chatSaysSo) {
    progress = "updating";
  }
  return (
    <PanelProgressToast
      panel="agent"
      progress={progress}
      onReconnect={reconnectNow}
      toast={toast}
      onDismiss={onDismiss}
    />
  );
}
